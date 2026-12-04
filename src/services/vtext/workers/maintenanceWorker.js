// services/vtext/workers/maintenanceWorker.js
//
// Phase 0: a single named job, "noop-heartbeat", run as a BullMQ repeatable
// job scheduler every 30s. It just proves the worker process is alive by
// writing a timestamp to Redis — GET /api/v1/vtext/health reads that same
// key to report worker liveness to anyone curious, without the web process
// needing to talk to BullMQ directly.
//
// Later phases (sendify-infra.md §4.6) add line-health-sweep, line-reconcile,
// stuck-message-sweep, daily-rollover and backlog-alert as more named jobs on
// this same queue/worker — this file grows, it doesn't get replaced.
const { Worker } = require("bullmq");
const { bullmqConnection } = require("../queue/connection");
const { QUEUE_NAMES, QUEUE_PREFIX, getMaintenanceQueue, getRouteQueue, getLineQueue } = require("../queue/queues");
const { getRedisClient } = require("../queue/connection");
const VtextMessage = require("../../../model/vtext/vtextMessageModel");
const VtextLine = require("../../../model/vtext/vtextLineModel");
const VtextLineUsage = require("../../../model/vtext/vtextLineUsageModel");
const VtextLineEvent = require("../../../model/vtext/vtextLineEventModel");
const { getAdapter, listAdapters } = require("../channels/registry");
const { evaluateAndMaybeQuarantine, statusBeforeOffline } = require("../vtextLineHealthService");
const { runFollowUpSweep } = require("../vtextFollowUpService");
const { sendAlertWithCooldown, getAlertWatermark, setAlertWatermark } = require("../vtextAlertService");
const capacity = require("../vtextCapacityService");
const { dayKey } = capacity;
const { notifyVtextAlert } = require("../../shared/slackService");
const { publishEvent } = require("../vtextEventsBus");
const smsFallback = require("../vtextSmsFallbackService");
const { reportTextProblem } = require("../vtextTextProblemAlert");
const { runCatchup, runReadRecheck, confirmBeforeGivingUp } = require("../vtextBluebubblesCatchup");
const { runDeadLineCheck } = require("../vtextDeadLineAlert");
const { runNeedsHumanReminders } = require("../vtextNeedsHumanReminder");

const HEARTBEAT_KEY = "vtext:worker:lastHeartbeatAt";

async function runNoopHeartbeat() {
  await getRedisClient().set(HEARTBEAT_KEY, new Date().toISOString());
}

// Phase 2 (sendify-infra.md §4.6/§4.7): the Redis-loss recovery mechanism.
// Rather than tracking exact BullMQ job ids and checking existence (fragile —
// our route jobs get a fresh timestamped id on every re-add specifically to
// avoid id-reuse collisions, so there's no single "the" job id to check), this
// re-enqueues any message that's been sitting in a pre-send status for longer
// than it reasonably should — which is true whether the underlying cause was
// a Redis flush, a crashed worker that never got to it, or anything else.
// Re-adding a route job for a message that's actually already moving is
// harmless: routeWorker's own status check (STATUSES_ROUTABLE) makes it a no-op.
const STUCK_SENDING_MIN = Number(process.env.VTEXT_STUCK_SENDING_MIN || 10);
const STUCK_QUEUED_MIN = Number(process.env.VTEXT_STUCK_QUEUED_MIN || 2);
// An iMessage text that BlueBubbles accepted but never reported Sent/Delivered for did not get out
// (the Mac's Messages app shows "Not Delivered", usually a non-iMessage number). BlueBubbles sends no
// error for it, so without this the message stays "accepted" for good. The lookback keeps old history
// from flipping when this first runs.
const UNCONFIRMED_MIN = () => Number(process.env.VTEXT_UNCONFIRMED_MIN || 10);
const UNCONFIRMED_LOOKBACK_HOURS = () => Number(process.env.VTEXT_UNCONFIRMED_LOOKBACK_HOURS || 48);
const NO_RECEIPT_CODE = "no-receipt";

/**
 * @param {object} [opts]
 * @param {string} [opts.messageId] - check only this text (the /deal 45-second or 2-minute check,
 *   "deal-text-receipt-check"); its job is delayed by the wait already, so no age filter beyond the lookback
 * @param {number} [opts.minutes] - the wait for the sweep (default VTEXT_UNCONFIRMED_MIN, 10)
 * @param {string} [opts.waitText] - the wait as named in the error and logs ("45 seconds"; default "<minutes> minutes")
 */
async function runUnconfirmedSendSweep({ messageId, minutes = UNCONFIRMED_MIN(), waitText = `${minutes} minutes` } = {}) {
  const channelTypes = listAdapters().filter((a) => a.capabilities?.confirmsEveryDelivery).map((a) => a.type);
  if (!channelTypes.length) return 0;

  const now = Date.now();
  const lookback = new Date(now - UNCONFIRMED_LOOKBACK_HOURS() * 3_600_000);
  const candidates = await VtextMessage.find({
    direction: "out",
    status: "accepted",
    channelType: { $in: channelTypes },
    ...(messageId
      ? { _id: messageId, updatedAt: { $gt: lookback } }
      : { updatedAt: { $lt: new Date(now - minutes * 60_000), $gt: lookback } }),
  }).select("_id conversationId lineId provider").lean();

  let marked = 0;
  for (const c of candidates) {
    // Before giving up, ask the Mac itself: the receipt may exist there and only the webhook push was lost.
    // If the Mac has a status (delivered / read / not delivered) it is applied like a receipt and the text is left alone.
    if (await confirmBeforeGivingUp(c)) continue;
    // The filter repeats the status, so a receipt that lands between the find and this write wins.
    const result = await VtextMessage.updateOne(
      { _id: c._id, status: "accepted" },
      {
        $set: {
          status: "unknown",
          failedAt: new Date(),
          error: { kind: "transient", code: NO_RECEIPT_CODE, message: `No delivery confirmation after ${waitText}` },
        },
        $push: { statusHistory: { status: "unknown", at: new Date(), detail: "no delivery receipt" } },
      }
    );
    if (result.modifiedCount) {
      marked += 1;
      publishEvent({ type: "message.updated", messageId: String(c._id), conversationId: c.conversationId ? String(c.conversationId) : null, status: "unknown" });
      // No receipt does not prove failure (the iMessage may have arrived), so this only sends by SMS in "auto" mode.
      // The default "verify" mode leaves it for a person (the "Send by SMS" button on the Failed tab).
      let fallback = null;
      if (smsFallback.isEnabled() && smsFallback.noReceiptMode() === "auto") {
        try {
          const original = await VtextMessage.findById(c._id);
          if (original) fallback = await smsFallback.maybeQueueSmsFallback(original, { trigger: "no-receipt-auto", reason: NO_RECEIPT_CODE });
        } catch (err) {
          console.error(`[vtext sms-fallback] could not queue the fallback for ${c._id}:`, err.message);
          fallback = { queued: false, reason: `the fallback could not be queued (${err.message})` };
        }
      }
      // Posts nothing when the SMS is now on its way; otherwise says why not, or asks a person to check (verify mode).
      await reportTextProblem(c._id, { fallback });
    }
  }
  if (marked > 0) console.warn(`[vtext stuck-sweep] ${marked} iMessage text(s) with no delivery receipt after ${waitText} -> marked "unknown"`);
  return marked;
}

// "assigned" = routed to a line, waiting for that line's send job. A route job does nothing for it (routeWorker
// only takes queued / waiting-*), so a message whose send job was lost (a Redis flush or outage) used to sit here
// for good while every sweep logged "re-enqueued". Now:
//  - the line is routable and a send job is still waiting / delayed / active -> leave it (it is just slow);
//  - the line is routable and no send job exists -> add a fresh one (a unique job id: BullMQ ignores a repeated id);
//  - the message has waited longer than STALE_ASSIGNED_HOURS -> mark it "unknown" (visible in Vtext -> Failed,
//    posted to Slack as 🔴 "Text was never sent", can be retried by hand) instead of sending an old text on its own;
//  - the line is not routable (offline, paused...) -> leave it: its jobs wait there until the line is back.
const STALE_ASSIGNED_HOURS = () => Number(process.env.VTEXT_STALE_ASSIGNED_HOURS || 12);
const STUCK_ASSIGNED_CODE = "stuck-assigned";

/**
 * Takes texts off a down line's queue and puts them back for routing: removes the send job, frees the line's capacity,
 * clears the line. No exclusion is added, so a text still waiting when the line is back can use it again.
 * @returns {Promise<number>} how many were moved
 */
async function moveOffDownLine(lineId, messages, { releaseCapacity, routeQueueFor, lineQueueFor, now }) {
  let moved = 0;
  for (const m of messages) {
    try {
      const job = await lineQueueFor(lineId).getJob(`send-${m._id}`);
      if (job) await job.remove();
    } catch {
      // best-effort: the status flip below is what stops the old job from sending (lineSendWorker skips a non-assigned text)
    }
    const r = await VtextMessage.updateOne(
      { _id: m._id, status: "assigned" },
      {
        $set: { status: "queued" },
        $unset: { lineId: 1, conversationId: 1 },
        $push: { statusHistory: { status: "queued", at: new Date(now), detail: "its iMessage line is down, routed again" } },
      }
    );
    if (!r.modifiedCount) continue;
    await releaseCapacity({ _id: lineId }, dayKey(m.assignedAt || m.updatedAt || new Date(now)), { wasReply: m.isReplyToInbound, wasNewRecipient: m.reservedNewLead });
    await routeQueueFor().add("route", { messageId: String(m._id) }, { jobId: `route-${m._id}-linedown-${now}` });
    moved += 1;
  }
  return moved;
}

async function recoverAssignedMessages(messages, deps = {}) {
  const lineQueueFor = deps.getLineQueue || getLineQueue;
  const routeQueueFor = deps.getRouteQueue || getRouteQueue;
  const findLine = deps.findLine || ((id) => VtextLine.findById(id).lean());
  const releaseCapacity = deps.release || capacity.release;
  const now = deps.now ? deps.now() : Date.now();
  const out = { resent: 0, expired: 0, waiting: 0, rerouted: 0 };

  const byLine = new Map();
  for (const m of messages) {
    if (!m.lineId) {
      // no line recorded: put it back in line for routing
      const r = await VtextMessage.updateOne({ _id: m._id, status: "assigned" }, { $set: { status: "queued" } });
      if (r.modifiedCount) {
        await routeQueueFor().add("route", { messageId: String(m._id) }, { jobId: `route-${m._id}-sweep-${now}` });
        out.rerouted += 1;
      }
      continue;
    }
    const key = String(m.lineId);
    if (!byLine.has(key)) byLine.set(key, []);
    byLine.get(key).push(m);
  }

  for (const [lineId, list] of byLine) {
    const line = await findLine(lineId);
    if (!line || !VtextLine.ROUTABLE_STATUSES.includes(line.status)) {
      // A down iMessage line (offline, paused, quarantined): with the SMS fallback on, its waiting texts go back for
      // routing, where the router sends them by SMS (a reply after its wait). Otherwise they wait for the line.
      if (line?.channelType === smsFallback.IMESSAGE && smsFallback.isEnabled()) {
        out.rerouted += await (deps.moveOffLine || moveOffDownLine)(lineId, list, { releaseCapacity, routeQueueFor, lineQueueFor, now });
      } else {
        out.waiting += list.length;
      }
      continue;
    }
    const queue = lineQueueFor(lineId);
    const live = new Set((await queue.getJobs(["waiting", "delayed", "active"])).map((j) => String(j?.data?.messageId)));

    for (const m of list) {
      if (live.has(String(m._id))) { out.waiting += 1; continue; }
      const assignedAt = m.assignedAt || m.updatedAt || new Date(now);
      const reservationDay = dayKey(assignedAt);

      if (now - new Date(assignedAt).getTime() > STALE_ASSIGNED_HOURS() * 3_600_000) {
        const r = await VtextMessage.updateOne(
          { _id: m._id, status: "assigned" },
          {
            $set: {
              status: "unknown",
              failedAt: new Date(now),
              error: { kind: "transient", code: STUCK_ASSIGNED_CODE, message: `Never sent: its send job was lost, and it waited over ${STALE_ASSIGNED_HOURS()} hours` },
            },
            $push: { statusHistory: { status: "unknown", at: new Date(now), detail: "stuck assigned, send job missing" } },
          }
        );
        if (r.modifiedCount) {
          await releaseCapacity(line, reservationDay, { wasReply: m.isReplyToInbound, wasNewRecipient: m.reservedNewLead });
          publishEvent({ type: "message.updated", messageId: String(m._id), conversationId: m.conversationId ? String(m.conversationId) : null, status: "unknown" });
          out.expired += 1;
          // It was never sent, so an SMS copy cannot double up. The fallback's own checks still apply (age, a reply
          // since, opt-out, texting hours), so a text that is too old by now is not sent.
          let fallback = null;
          if (line.channelType === smsFallback.IMESSAGE && smsFallback.isEnabled()) {
            try {
              const original = await VtextMessage.findById(m._id);
              if (original) fallback = await (deps.queueSmsFallback || smsFallback.maybeQueueSmsFallback)(original, { trigger: "never-sent", reason: STUCK_ASSIGNED_CODE });
            } catch (err) {
              console.error(`[vtext sms-fallback] could not queue the fallback for ${m._id}:`, err.message);
              fallback = { queued: false, reason: `the fallback could not be queued (${err.message})` };
            }
          }
          await (deps.reportTextProblem || reportTextProblem)(m._id, { fallback });
        }
        continue;
      }

      await queue.add("send", { messageId: String(m._id), reservationDay }, { jobId: `send-${m._id}-sweep-${now}` });
      out.resent += 1;
    }
  }
  return out;
}

async function runStuckMessageSweep() {
  const sendingCutoff = new Date(Date.now() - STUCK_SENDING_MIN * 60_000);
  const sendingResult = await VtextMessage.updateMany(
    { status: "sending", updatedAt: { $lt: sendingCutoff } },
    { $set: { status: "unknown" } }
  );
  if (sendingResult.modifiedCount > 0) {
    console.warn(`[vtext stuck-sweep] ${sendingResult.modifiedCount} message(s) stuck "sending" > ${STUCK_SENDING_MIN}min -> marked "unknown"`);
  }

  const queuedCutoff = new Date(Date.now() - STUCK_QUEUED_MIN * 60_000);
  // A message held for later (scheduledFor in the future) isn't stuck: its delayed job sends it on time,
  // and if that job is lost, this sweep picks it up once the time has come.
  const stuckQueued = await VtextMessage.find({
    status: { $in: ["queued", "assigned", "waiting-capacity", "waiting-window"] },
    updatedAt: { $lt: queuedCutoff },
    $or: [{ scheduledFor: null }, { scheduledFor: { $lte: new Date() } }],
  });
  const routeQueue = getRouteQueue();
  const toRoute = stuckQueued.filter((m) => m.status !== "assigned");
  for (const message of toRoute) {
    await routeQueue.add("route", { messageId: String(message._id) }, { jobId: `route-${message._id}-sweep-${Date.now()}` });
  }
  if (toRoute.length > 0) {
    console.warn(`[vtext stuck-sweep] re-enqueued ${toRoute.length} message(s) stuck pre-send > ${STUCK_QUEUED_MIN}min`);
  }

  const assigned = stuckQueued.filter((m) => m.status === "assigned");
  if (assigned.length > 0) {
    const r = await recoverAssignedMessages(assigned);
    if (r.resent || r.expired || r.rerouted) {
      console.warn(`[vtext stuck-sweep] assigned message(s) with no send job: ${r.resent} re-sent, ${r.expired} marked "unknown" (too old), ${r.rerouted} put back for routing`);
    }
  }

  await runUnconfirmedSendSweep();
}

// §4.6/§7.4: heartbeat-staleness -> offline, and restoration when healthy
// again. A line going offline is NOT the same as quarantine (§7.4) — offline
// is "can't currently reach the device," reversible automatically; quarantine
// is "this line is misbehaving," reversible only by an admin.
const HEARTBEAT_STALE_MIN = Number(process.env.VTEXT_HEARTBEAT_STALE_MIN || 15);

async function runLineHealthSweep() {
  const staleCutoff = new Date(Date.now() - HEARTBEAT_STALE_MIN * 60_000);

  // Going offline: warming/active lines with a stale (or missing) heartbeat,
  // confirmed by a failing healthCheck() (not heartbeat staleness alone —
  // the heartbeat event itself might just not be wired up on a given
  // channel yet, which shouldn't by itself take a line offline).
  // +credentials is required here, not optional — every real adapter's
  // healthCheck() needs them to actually reach the provider. Missing this
  // was a real bug, found during the first real-device test: healthCheck()
  // threw ("no stored credentials — was it loaded with +credentials
  // selected?") on every single call, which the catch block below silently
  // turned into `healthy = false` — so a perfectly healthy line with no
  // heartbeat-webhook mechanism (BlueBubbles has none at all; its only
  // webhook events are new-message/updated-message) got auto-flipped
  // offline on its very first health sweep, every time, regardless of
  // actual health.
  const candidates = await VtextLine.find({ status: { $in: ["warming", "active"] } })
    .select("+credentials.iv +credentials.tag +credentials.ciphertext");
  for (const line of candidates) {
    const stale = !line.health?.lastHeartbeatAt || new Date(line.health.lastHeartbeatAt) < staleCutoff;
    if (!stale) continue;

    const adapter = getAdapter(line.channelType);
    let healthy = true;
    try {
      const result = await adapter.healthCheck({ line });
      healthy = !!result?.ok;
    } catch {
      healthy = false;
    }
    if (healthy) {
      // Channels with no heartbeat event (BlueBubbles) never get a lastHeartbeatAt,
      // so a passing health check is recorded as one. That makes "Last heartbeat"
      // in the admin UI meaningful and lets an offline line come back on its own.
      if (!adapter.capabilities?.heartbeat) {
        line.health = line.health || {};
        line.health.lastHeartbeatAt = new Date();
        await line.save();
      }
      continue;
    }

    const fromStatus = line.status;
    line.status = "offline";
    line.statusReason = `heartbeat stale > ${HEARTBEAT_STALE_MIN}min and healthCheck failed`;
    line.statusChangedAt = new Date();
    line.statusChangedBy = { kind: "system" };
    await line.save();
    await VtextLineEvent.create({ lineId: line._id, type: "heartbeat-lost", from: fromStatus, to: "offline", reason: line.statusReason, actor: { kind: "system" } });
    publishEvent({ type: "line.updated", lineId: String(line._id), status: "offline" });
    notifyVtextAlert({
      level: "error",
      icon: "🔴",
      title: `Line offline: ${line.name}`,
      fields: [
        { label: "Line", value: line.name },
        { label: "Channel", value: line.channelType === "twilio-sms" ? "SMS (Twilio)" : "iMessage (BlueBubbles)" },
        { label: "Why", value: `No sign of life for over ${HEARTBEAT_STALE_MIN} minutes, and its health check failed`, wide: true },
        { label: "What it means", value: "Texts for this line wait until it is back (nothing is lost). It comes back by itself once the check passes.", wide: true },
        { label: "What to check", value: line.channelType === "twilio-sms" ? "The Twilio console and the line's keys" : "Is the Mac Mini on and online? Are BlueBubbles and ngrok running?", wide: true },
      ],
    }).catch(() => {});
  }

  // Restoration: an offline line whose heartbeat is fresh again goes back to
  // whatever status it was in right before going offline (read from its own
  // most recent heartbeat-lost event, rather than a new schema field).
  const offlineLines = await VtextLine.find({ status: "offline" })
    .select("+credentials.iv +credentials.tag +credentials.ciphertext");
  for (const line of offlineLines) {
    let fresh = line.health?.lastHeartbeatAt && new Date(line.health.lastHeartbeatAt) >= staleCutoff;
    let restoredBy = "heartbeat restored";

    // A line whose channel has no heartbeat can never prove it is back through one.
    // Before this, a BlueBubbles line that went offline (say the Mac lost its
    // network for an hour) stayed offline forever. Use the health check instead.
    if (!fresh && !getAdapter(line.channelType).capabilities?.heartbeat) {
      let healthy = false;
      try {
        healthy = !!(await getAdapter(line.channelType).healthCheck({ line }))?.ok;
      } catch {
        healthy = false;
      }
      if (healthy) {
        line.health = line.health || {};
        line.health.lastHeartbeatAt = new Date();
        fresh = true;
        restoredBy = "health check passing again";
      }
    }
    if (!fresh) continue;

    const restoreTo = await statusBeforeOffline(line._id);
    const offlineSince = line.statusChangedAt ? new Date(line.statusChangedAt) : null;

    line.status = restoreTo;
    line.statusReason = restoredBy;
    line.statusChangedAt = new Date();
    line.statusChangedBy = { kind: "system" };
    await line.save();
    await VtextLineEvent.create({ lineId: line._id, type: "heartbeat-restored", from: "offline", to: restoreTo, actor: { kind: "system" } });
    publishEvent({ type: "line.updated", lineId: String(line._id), status: restoreTo });
    const downMin = offlineSince ? Math.max(1, Math.round((Date.now() - offlineSince.getTime()) / 60_000)) : null;
    notifyVtextAlert({
      level: "info",
      icon: "🟢",
      title: `Line back online: ${line.name}`,
      fields: [
        { label: "Line", value: line.name },
        { label: "Was down for", value: downMin ? (downMin < 120 ? `about ${downMin} min` : `about ${Math.round(downMin / 60)} hours`) : undefined },
        { label: "How", value: restoredBy },
        { label: "What happens now", value: "Texts that waited are sent again by themselves.", wide: true },
      ],
    }).catch(() => {});
  }

  // Failure-rate quarantine check — consecutiveFailures is evaluated live in
  // lineSendWorker on every failure; this catches the failureRateRecent
  // trigger, which needs a query over recent history rather than a counter.
  const routableLines = await VtextLine.find({ status: { $in: ["warming", "active"] } });
  for (const line of routableLines) {
    await evaluateAndMaybeQuarantine(line);
  }
}

// §4.6/§7.6: rolls up the last 7 days of vtextLineUsage into
// line.health.replyRatio7d/sentLast7d (the §7.4 soft-throttle inputs), and
// advances warming -> active once a line's warm-up schedule has run its course.
async function runDailyRollover() {
  const lines = await VtextLine.find({ status: { $ne: "retired" } });
  const sevenDaysAgo = dayKey(new Date(Date.now() - 7 * 24 * 60 * 60 * 1000));

  for (const line of lines) {
    const usageRows = await VtextLineUsage.find({ lineId: line._id, day: { $gte: sevenDaysAgo } });
    const sent = usageRows.reduce((sum, r) => sum + (r.sent || 0), 0);
    const inbound = usageRows.reduce((sum, r) => sum + (r.inbound || 0), 0);

    line.health = line.health || {};
    line.health.sentLast7d = sent;
    line.health.replyRatio7d = sent > 0 ? inbound / sent : 0;

    // A line with no schedule of its own warms up on the channel's default one (the cap already uses it), so
    // the check reads the same schedule; before, such a line stayed "warming" for good.
    if (line.status === "warming" && line.warmup?.startedAt) {
      if (capacity.warmupComplete(line)) {
        line.status = "active";
        line.statusReason = "warm-up schedule complete";
        line.statusChangedAt = new Date();
        line.statusChangedBy = { kind: "system" };
        await VtextLineEvent.create({ lineId: line._id, type: "warmup-advanced", from: "warming", to: "active", actor: { kind: "system" } });
      }
    }

    await line.save();
  }
}

const BACKLOG_ALERT_THRESHOLD = Number(process.env.VTEXT_BACKLOG_ALERT || 200);
// This job runs every 5 minutes, and a backlog can last for hours. Without a cooldown the
// same alert posted every 5 minutes for as long as the backlog stood.
const BACKLOG_ALERT_COOLDOWN_MS = Number(process.env.VTEXT_BACKLOG_ALERT_COOLDOWN_MIN || 120) * 60_000;

async function runBacklogAlert() {
  const count = await VtextMessage.countDocuments({ status: "waiting-capacity" });
  if (count > BACKLOG_ALERT_THRESHOLD) {
    await sendAlertWithCooldown("backlog", BACKLOG_ALERT_COOLDOWN_MS, {
      level: "warning",
      icon: "⚠️",
      title: `${count} texts waiting for line capacity`,
      fields: [
        { label: "Waiting", value: count },
        { label: "Alert above", value: BACKLOG_ALERT_THRESHOLD },
        { label: "What it means", value: "The lines have hit their daily limits, so these texts go out over the next days unless capacity is added.", wide: true },
        { label: "What to check", value: "Vtext → Lines (daily limits, paused or offline lines)", wide: true },
      ],
    }).catch((err) => console.error("[vtext backlog-alert] could not send:", err.message));
  }
}

// Failed texts used to be summed up here every 15 minutes ("failed-send-digest"). Each one is now posted on
// its own, with the lead and what went wrong, by vtextTextProblemAlert.js at the moment it fails.
const RETIRED_SCHEDULERS = ["failed-send-digest"];

// Refreshes the property knowledge base (Qdrant) the AI replies search, so edits to a property reach it
// within a day. Skipped quietly unless the knowledge lookup is on and Qdrant is configured. The
// watermark keeps a restart (BullMQ may run a new scheduler once straight away) from re-embedding
// every property again.
const RAG_SYNC_KEY = "ragSyncAt";
async function runRagSync() {
  if (process.env.VTEXT_RAG_ENABLED !== "true" || !process.env.QDRANT_URL || !process.env.QDRANT_API_KEY) return;

  const minGapMs = Number(process.env.VTEXT_RAG_SYNC_MIN_GAP_MS || 20 * 60 * 60_000);
  const last = await getAlertWatermark(RAG_SYNC_KEY);
  if (last && Date.now() - last.getTime() < minGapMs) return;
  const startedAt = new Date();

  const { syncAllProperties } = require("../../rag/ragSyncService");
  // Same selection as the default (every property with a slug), minus test properties.
  const summary = await syncAllProperties({ query: { slug: { $type: "string", $ne: "" }, isTestProperty: { $ne: true } } });
  await setAlertWatermark(RAG_SYNC_KEY, startedAt);
  try {
    const { syncFaq } = require("../../rag/faqSyncService");
    const faq = await syncFaq();
    console.log(`[vtext rag-sync] FAQ: ${faq.status}, ${faq.chunks} entries`);
  } catch (err) {
    console.error("[vtext rag-sync] FAQ refresh failed:", err.message); // the property refresh above already succeeded
  }

  if (summary.errors.length) {
    await notifyVtextAlert({
      level: "warning",
      title: "AI knowledge base refresh had errors",
      fields: [
        { label: "Refreshed", value: `${summary.synced.length} properties` },
        { label: "Failed", value: summary.errors.slice(0, 5).map((e) => `${e.slug}: ${e.error}`).join("\n").slice(0, 600) },
      ],
    }).catch(() => {});
  }
}

const JOB_HANDLERS = {
  "noop-heartbeat": runNoopHeartbeat,
  "stuck-message-sweep": runStuckMessageSweep,
  "line-health-sweep": runLineHealthSweep,
  "daily-rollover": runDailyRollover,
  "backlog-alert": runBacklogAlert,
  "followup-sweep": runFollowUpSweep,
  "failed-send-digest": async () => {}, // retired: a run already queued in Redis finishes quietly
  "rag-sync": runRagSync,
  "bluebubbles-catchup": () => runCatchup(),
  "bluebubbles-read-recheck": () => runReadRecheck(),
  "dead-line-check": () => runDeadLineCheck(),
  "needs-human-reminder": () => runNeedsHumanReminders(),
  // One-off, not repeating: lineSendWorker adds it 45 seconds (code text) or 2 minutes (notice) after a /deal text
  // goes out by iMessage. Still no receipt then -> the same handling as the 10-minute sweep (ask the Mac, mark
  // "unknown", SMS copy in auto mode). A job from before the 45-second change has no waitSec: it was 2 minutes.
  "deal-text-receipt-check": (job) =>
    runUnconfirmedSendSweep({ messageId: job?.data?.messageId, waitText: smsFallback.waitLabel(Number(job?.data?.waitSec) || 120) }),
};

async function processMaintenanceJob(job) {
  const handler = JOB_HANDLERS[job.name];
  if (!handler) {
    throw new Error(`[vtext maintenance] no handler for job "${job.name}"`);
  }
  await handler(job);
}

/**
 * Upserts the repeatable "noop-heartbeat" job. Idempotent — safe to call on
 * every worker boot (BullMQ's upsertJobScheduler replaces, not duplicates,
 * a scheduler with the same id).
 */
async function ensureMaintenanceSchedulers() {
  const queue = getMaintenanceQueue();
  await queue.upsertJobScheduler(
    "noop-heartbeat",
    { every: 30_000 },
    { name: "noop-heartbeat" },
  );
  // These were originally run far faster than the plan's stated cadence on
  // the assumption that a no-op tick (nothing actually stuck/unhealthy) is
  // free. It isn't: BullMQ does real Redis bookkeeping on every scheduled
  // tick regardless of whether the job's own logic finds anything to do
  // (scheduling the next run, lock acquire/release, marking active then
  // completed). At 60s/60s/5min across three jobs that added up fast enough
  // to burn through a big chunk of Upstash's free monthly command quota in
  // under a day. Defaults now match the plan's intended production cadence;
  // set the env var below to something faster ONLY for local dev/testing
  // responsiveness, never leave it unset-fast in a deployed environment.
  await queue.upsertJobScheduler(
    "stuck-message-sweep",
    { every: Number(process.env.VTEXT_STUCK_MESSAGE_SWEEP_INTERVAL_MS || 10 * 60_000) },
    { name: "stuck-message-sweep" },
  );
  await queue.upsertJobScheduler(
    "line-health-sweep",
    { every: Number(process.env.VTEXT_LINE_HEALTH_SWEEP_INTERVAL_MS || 15 * 60_000) },
    { name: "line-health-sweep" },
  );
  await queue.upsertJobScheduler(
    "daily-rollover",
    { every: Number(process.env.VTEXT_DAILY_ROLLOVER_INTERVAL_MS || 24 * 60 * 60_000) },
    { name: "daily-rollover" },
  );
  await queue.upsertJobScheduler(
    "backlog-alert",
    { every: Number(process.env.VTEXT_BACKLOG_ALERT_INTERVAL_MS || 5 * 60_000) },
    { name: "backlog-alert" },
  );
  // One Redis tick per 15 min is cheap; the sweep itself is a single indexed Mongo query when nothing is due.
  await queue.upsertJobScheduler(
    "followup-sweep",
    { every: Number(process.env.VTEXT_FOLLOWUP_SWEEP_INTERVAL_MS || 15 * 60_000) },
    { name: "followup-sweep" },
  );
  // The scheduler lives in Redis, so dropping it from this list alone would keep it firing: remove it.
  for (const id of RETIRED_SCHEDULERS) {
    await queue.removeJobScheduler(id).catch((err) => console.error(`[vtext maintenance] could not remove the retired "${id}" scheduler:`, err.message));
  }
  // Ask the Mac for receipts and replies its webhook push may have lost (vtextBluebubblesCatchup.js). One request
  // per line per run, because the Mac sits behind ngrok's free plan: every 10 min ≈ 4,300 a month, every 2 h ≈ 360.
  await queue.upsertJobScheduler(
    "bluebubbles-catchup",
    { every: Number(process.env.VTEXT_BB_CATCHUP_INTERVAL_MS || 10 * 60_000) },
    { name: "bluebubbles-catchup" },
  );
  // 🔴 when an iMessage line sends but nothing gets delivered for hours (vtextDeadLineAlert.js). One Mongo query per line.
  await queue.upsertJobScheduler(
    "dead-line-check",
    { every: Number(process.env.VTEXT_DEAD_LINE_CHECK_INTERVAL_MS || 30 * 60_000) },
    { name: "dead-line-check" },
  );
  // ⏰ Slack reminder when a "Needs a human" customer still has no team reply after 30 min / 2 h (vtextNeedsHumanReminder.js).
  // Every 10 min ≈ 4,300 Redis ticks a month; one small indexed Mongo query when nothing is waiting.
  await queue.upsertJobScheduler(
    "needs-human-reminder",
    { every: Number(process.env.VTEXT_NEEDS_HUMAN_REMINDER_INTERVAL_MS || 10 * 60_000) },
    { name: "needs-human-reminder" },
  );
  await queue.upsertJobScheduler(
    "bluebubbles-read-recheck",
    { every: Number(process.env.VTEXT_READ_RECHECK_INTERVAL_MS || 2 * 60 * 60_000) },
    { name: "bluebubbles-read-recheck" },
  );
  // The knowledge-base refresh only exists when the AI knowledge lookup is switched on, so a deploy
  // without it adds no Redis ticks at all. Daily is plenty for property data.
  if (process.env.VTEXT_RAG_ENABLED === "true") {
    await queue.upsertJobScheduler(
      "rag-sync",
      { every: Number(process.env.VTEXT_RAG_SYNC_INTERVAL_MS || 24 * 60 * 60_000) },
      { name: "rag-sync" },
    );
  }
}

let worker = null;

function startMaintenanceWorker() {
  if (worker) return worker;
  worker = new Worker(QUEUE_NAMES.MAINTENANCE, processMaintenanceJob, {
    connection: bullmqConnection(),
    prefix: QUEUE_PREFIX,
    concurrency: 1,
    // BullMQ's 30s default stalled-check runs continuously regardless of
    // traffic — a real, measured contributor to Upstash command usage.
    stalledInterval: 90_000,
  });
  worker.on("failed", (job, err) => {
    console.error(`[vtext maintenance] job "${job?.name}" failed:`, err.message);
  });
  return worker;
}

async function stopMaintenanceWorker() {
  if (worker) {
    await worker.close();
    worker = null;
  }
}

module.exports = {
  HEARTBEAT_KEY,
  runLineHealthSweep,
  runBacklogAlert,
  runUnconfirmedSendSweep,
  JOB_HANDLERS, // for tests
  recoverAssignedMessages,
  ensureMaintenanceSchedulers,
  startMaintenanceWorker,
  stopMaintenanceWorker,
};
