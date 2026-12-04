// services/vtext/workers/routeWorker.js
//
// Processes the vtext-route queue (sendify-infra.md §4.3, routeWorker
// section). Picks a line, reserves capacity, creates/updates the
// conversation, and hands off to that line's own queue for the actual send.
// Never sends anything itself — that's lineSendWorker's job.
const { Worker } = require("bullmq");
const VtextMessage = require("../../../model/vtext/vtextMessageModel");
const VtextContact = require("../../../model/vtext/vtextContactModel");
const VtextConversation = require("../../../model/vtext/vtextConversationModel");
const { bullmqConnection } = require("../queue/connection");
const { QUEUE_NAMES, QUEUE_PREFIX, getLineQueue } = require("../queue/queues");
const { canSend, logGateDecision } = require("../vtextComplianceService");
const { getSettings, isConsentRequired } = require("../vtextSettingsService");
const { selectLine } = require("../vtextRouter");
const capacity = require("../vtextCapacityService");

const WAITING_CAPACITY_RETRY_MS = 15 * 60 * 1000; // 15 min, per sendify-infra.md §4.3
// "waiting-window" is a legacy status from the removed quiet-hours feature;
// kept routable so any message still parked in it drains instead of sticking.
const STATUSES_ROUTABLE = ["queued", "waiting-window", "waiting-capacity"];

function uniqueRouteJobId(messageId) {
  return `route-${messageId}-${Date.now()}`;
}

async function requeueRoute(messageId, delayMs) {
  const { getRouteQueue } = require("../queue/queues");
  await getRouteQueue().add("route", { messageId: String(messageId) }, { jobId: uniqueRouteJobId(messageId), delay: delayMs });
}

function jitterMs(line, limits) {
  const { min = 0, max = 0 } = limits.jitterMs || {};
  if (max <= min) return min;
  return min + Math.floor(Math.random() * (max - min));
}

const NOT_SENT = ["failed", "blocked", "cancelled"];

/** Did the first text of a pair (by idempotencyKey) get out, by itself or by its SMS copy? */
async function firstTextWentOut(key) {
  const first = await VtextMessage.findOne({ idempotencyKey: key }).select("_id status").lean();
  if (!first) return false;
  if (!NOT_SENT.includes(first.status)) return true;
  return Boolean(await VtextMessage.exists({ fallbackOf: first._id, status: { $nin: NOT_SENT } }));
}

async function processRouteJob(job) {
  const { messageId } = job.data;
  const message = await VtextMessage.findById(messageId);
  if (!message) {
    console.warn(`[vtext route] message ${messageId} not found, dropping job`);
    return;
  }

  // Idempotent: a message already past routing (assigned/sending/terminal) was
  // already handled by a previous run of this job — nothing to do.
  if (!STATUSES_ROUTABLE.includes(message.status)) {
    return;
  }

  // A held message (scheduledFor, e.g. a Toorak text waiting for 9 AM) never goes early, however this job
  // got here (a re-queue, the stuck sweep, an admin retry): put it back for the rest of the wait.
  const waitMs = message.scheduledFor ? new Date(message.scheduledFor).getTime() - Date.now() : 0;
  if (waitMs > 1000) {
    await requeueRoute(message._id, waitMs);
    return;
  }

  const contact = await VtextContact.findById(message.contactId);
  if (!contact) {
    message.status = "failed";
    message.error = { kind: "compliance", message: "contact no longer exists" };
    message.failedAt = new Date();
    await message.save();
    return;
  }

  // A second text of a pair (origin.skipIfRepliedAfter): they replied since the first, so Maya is chatting with
  // them and this one is not sent. Checked here, at send time, because it is queued hours ahead.
  const repliedAfter = message.origin?.skipIfRepliedAfter;
  if (repliedAfter && contact.lastInboundAt && new Date(contact.lastInboundAt) > new Date(repliedAfter)) {
    message.status = "cancelled";
    message.statusHistory.push({ status: "cancelled", detail: "they replied since the first text" });
    await message.save();
    return;
  }
  // ...and it only goes if the first text got out: by itself, or by its SMS copy.
  if (message.origin?.afterKey && !(await firstTextWentOut(message.origin.afterKey))) {
    message.status = "cancelled";
    message.statusHistory.push({ status: "cancelled", detail: "the first text did not go out" });
    await message.save();
    return;
  }

  // Gate #2 — a STOP could have arrived between enqueue and now. Pass
  // contact.lastInboundAt as context so the conversational-reply exemption
  // (§6.3) can actually fire — found this missing entirely: without it, a
  // genuine timely reply to an inbound message had no way to pass the gate
  // through the real pipeline, only in a direct unit-style call to canSend().
  const complianceResult = canSend(
    contact,
    { isReplyToInbound: message.isReplyToInbound, origin: message.origin },
    { lastInboundAt: contact.lastInboundAt, requireConsent: isConsentRequired(await getSettings()) }
  );
  logGateDecision("route", contact, complianceResult, message._id);
  if (!complianceResult.allowed) {
    message.status = "blocked";
    message.error = { kind: complianceResult.errorKind, message: complianceResult.reason };
    await message.save();
    return;
  }

  // waitingOnStickyLine: the contact's sticky line for this channel is the
  // right answer but it's over budget right now — stay stuck to it and wait,
  // rather than silently switching the contact to a different number
  // mid-conversation (vtextRouter.pickInChannel's "WAIT" case, §7.2).
  const { line, waitingOnStickyLine, retryInMs, smsInstead } = await selectLine(message, contact);
  if (!line) {
    message.status = "waiting-capacity";
    const detail = retryInMs ? "iMessage line down, a reply waits a while before going by SMS" : waitingOnStickyLine ? "sticky line over budget" : "no routable line with capacity";
    message.statusHistory.push({ status: "waiting-capacity", detail });
    await message.save();
    await requeueRoute(message._id, retryInMs || WAITING_CAPACITY_RETRY_MS);
    return;
  }
  if (smsInstead) message.statusHistory.push({ status: "queued", detail: `sent by SMS instead: ${smsInstead}` });

  const existingConversation = await VtextConversation.findOne({ contactId: contact._id, lineId: line._id });
  const isNewRecipient = !existingConversation;

  const reservation = await capacity.reserve(line, { isReply: message.isReplyToInbound, isNewRecipient });
  if (!reservation.ok) {
    // Lost the race for this line's capacity (or its new-recipient slot) —
    // exclude it and go back through selectLine, same job (not a new one),
    // so one route job can hop lines without round-tripping the queue again.
    message.excludeLineIds = [...(message.excludeLineIds || []), line._id];
    await message.save();
    return processRouteJob(job); // re-run with the updated exclusion list
  }

  const limits = capacity.limitsFor(line);

  const conversation = await VtextConversation.findOneAndUpdate(
    { contactId: contact._id, lineId: line._id },
    {
      $setOnInsert: {
        channelType: line.channelType,
        contactPhone: contact.phoneE164,
        lineAddress: line.address,
        firstOutboundAt: new Date(),
      },
      // The latest property texted about wins.
      ...(message.origin?.propertyId ? { $set: { propertyId: message.origin.propertyId } } : {}),
    },
    { upsert: true, new: true }
  );

  contact.stickyLines.set(line.channelType, line._id);
  await contact.save();

  message.lineId = line._id;
  message.reservedNewLead = isNewRecipient; // so a release gives the new-lead slot back
  message.conversationId = conversation._id;
  message.channelType = line.channelType;
  message.status = "assigned";
  message.assignedAt = new Date();
  await message.save();

  await getLineQueue(line._id).add(
    "send",
    { messageId: String(message._id), reservationDay: reservation.day },
    { jobId: `send-${message._id}`, delay: jitterMs(line, limits) }
  );
}

let worker = null;

function startRouteWorker() {
  if (worker) return worker;
  worker = new Worker(QUEUE_NAMES.ROUTE, processRouteJob, {
    connection: bullmqConnection(),
    prefix: QUEUE_PREFIX,
    concurrency: 5,
    // BullMQ's 30s default stalled-check runs continuously regardless of
    // traffic — a real, measured contributor to Upstash command usage.
    stalledInterval: 90_000,
  });
  worker.on("failed", (job, err) => {
    console.error(`[vtext route] job ${job?.id} failed:`, err.message);
  });
  return worker;
}

async function stopRouteWorker() {
  if (worker) {
    await worker.close();
    worker = null;
  }
}

module.exports = { processRouteJob, startRouteWorker, stopRouteWorker };
