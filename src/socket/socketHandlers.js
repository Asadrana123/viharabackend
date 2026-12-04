// socketHandlers.js
const AuctionRegistration = require('../model/bidding/auctionRegistration');
const rateLimiter = require('../middleware/socketRateLimitMiddleware');
const Product = require('../model/property/productModel');
const { hasAdminPanel } = require('../utils/adminAccess');
const User = require('../model/users/userModel');
const ManualBid = require('../model/bidding/manualBiddingModel');
const BidsManager = require('../utils/bidsManager');
const mongoose = require('mongoose');
const { trackBid } = require('../services/leads/leadEvents');
const sendEmail = require('../utils/sendEmail');
const getOutbidEmailTemplate = require('../htmlPages/bidding/outbidEmail');
const getAuctionWonEmailTemplate = require('../htmlPages/bidding/auctionWonEmail');
const getAuctionLostEmailTemplate = require('../htmlPages/bidding/auctionLostEmail');
const getLastHourReminderEmailTemplate = require('../htmlPages/bidding/lastHourReminderEmail');
const getAdminBidNotificationEmail = require('../htmlPages/bidding/adminBidNotificationEmail');
const { sendAuctionClosedSellerReport } = require('../controller/property/sellerController');
const {
  ensureCurrentRound,
  claimRoundClose,
  releaseRoundClose,
  fillRoundResult,
  startNewRound
} = require('../services/bidding/auctionRoundService');
const { resolvePropertyTimezone } = require('../utils/resolveTimezone');
const { DateTime } = require('luxon');

let activeAuctions;
let userAuctions;
let userSocketsMap;
let lastBroadcastTime;
let userBidThrottle;
let io;

const BROADCAST_THROTTLE = 500;
const COOLDOWN = 2000;

// Track scheduled reminder timeouts so we can cancel/reschedule on date change
const reminderTimeouts = new Map(); // auctionId -> timeoutId

function initializeHandlers(ioInstance, auctionsMap, userAuctionsMap, socketsMap, broadcastMap, bidThrottleMap) {
  activeAuctions = auctionsMap;
  userAuctions = userAuctionsMap;
  userSocketsMap = socketsMap;
  lastBroadcastTime = broadcastMap;
  userBidThrottle = bidThrottleMap;
  io = ioInstance;
}

// ─── Last-Hour Reminder ───────────────────────────────────────────────────────

async function sendLastHourReminderEmails(auctionId) {
  try {
    const auction = await Product.findById(auctionId).lean();
    if (!auction) return;

    // Re-check: if auction is already over by the time this fires, skip
    if (new Date() >= new Date(auction.auctionEndDate)) return;

    const propertyAddress = [auction.street, auction.city, auction.state]
      .filter(Boolean)
      .join(', ');

    const auctionLink = `https://www.vihara.ai//auction-bid/${auctionId}`;

    // Fetch all approved registrants for this auction
    const registrations = await AuctionRegistration.find({
      auctionId,
      status: 'approved'
    }).select('userId').lean();

    if (!registrations.length) return;

    const userIds = registrations.map(r => r.userId);
    const users = await User.find({ _id: { $in: userIds } })
      .select('name email')
      .lean();

    for (const user of users) {
      if (!user.email) continue;

      const html = getLastHourReminderEmailTemplate({
        name: user.name || 'Bidder',
        propertyAddress,
        currentBid: auction.currentBid,
        auctionLink,
        endTime: auction.auctionEndDate
      });

      sendEmail(
        user.email,
        user.name,
        `⏰ 1 Hour Left to Bid on ${propertyAddress}`,
        html
      );
    }

    console.log(`Last-hour reminder sent for auction ${auctionId} to ${users.length} bidder(s)`);
  } catch (err) {
    console.error(`Last-hour reminder error for auction ${auctionId}:`, err);
  }
}

function scheduleLastHourReminder(auctionId, endTime) {
  // Cancel any existing scheduled reminder for this auction
  if (reminderTimeouts.has(auctionId)) {
    clearTimeout(reminderTimeouts.get(auctionId));
    reminderTimeouts.delete(auctionId);
  }

  const ONE_HOUR_MS = 60 * 60 * 1000;
  const msUntilReminder = new Date(endTime).getTime() - Date.now() - ONE_HOUR_MS;

  // Only schedule if the reminder time is in the future
  if (msUntilReminder <= 0) return;

  const timeoutId = setTimeout(() => {
    reminderTimeouts.delete(auctionId);
    sendLastHourReminderEmails(auctionId);
  }, msUntilReminder);

  reminderTimeouts.set(auctionId, timeoutId);
  console.log(`Last-hour reminder scheduled for auction ${auctionId} in ${Math.round(msUntilReminder / 60000)} min`);
}

// ─────────────────────────────────────────────────────────────────────────────

// ─── Auction Finalization ─────────────────────────────────────────────────────
// Closes the property's current auction round exactly once, whichever gets here
// first: a browser countdown ('auction-timer') or the server-side
// auctionCloseJob. The atomic claim on the round guarantees the seller report
// goes out only once per round, and an auction whose end time hasn't passed is
// never closed. Returns the final results, or null if there was nothing to close.
// An auction that ends with no bids starts again as a new round 10 days later,
// same times of day. One with a winning bid becomes "pending" — only an admin marks it "sold".
const NO_BID_RERUN_DAYS = 10;

// Close the bid-less round (no seller report) and open the next one with the
// same terms, start and end moved NO_BID_RERUN_DAYS later on the property's
// local calendar, so 11:00–15:15 stays 11:00–15:15 across daylight-saving
// changes. The atomic claim on the round means a browser and the close job
// finishing at the same moment start only one new round.
async function rerunAuctionWithNoBids(auction) {
  const auctionId = String(auction._id);
  const current = await ensureCurrentRound(auction);
  const claimed = await claimRoundClose(current._id);
  if (!claimed) return;
  await fillRoundResult(claimed, auction, { highestBid: null, winnerId: null });

  const zone = resolvePropertyTimezone(auction);
  const later = (d) => DateTime.fromJSDate(new Date(d), { zone }).plus({ days: NO_BID_RERUN_DAYS }).toJSDate();
  const { product, round } = await startNewRound(auction._id, {
    auctionStartDate: later(auction.auctionStartDate || auction.auctionEndDate),
    auctionEndDate: later(auction.auctionEndDate),
    startBid: auction.startBid,
    reservePrice: auction.reservePrice ?? null,
    minIncrement: auction.minIncrement ?? null
  });

  console.log(`⏩ No bids on auction ${auctionId} — round ${round.roundNumber} runs ${round.auctionStartDate.toISOString()} → ${round.auctionEndDate.toISOString()}`);
  resetAuctionRoom(auctionId, { auctionStartDate: product.auctionStartDate, auctionEndDate: product.auctionEndDate });
}

async function finalizeAuction(auctionId) {
  const auction = await Product.findById(auctionId);
  if (!auction || !auction.auctionEndDate || new Date(auction.auctionEndDate) > new Date()) {
    return null; // not found or not ended yet
  }

  if (!auction.currentBidder) {
    await rerunAuctionWithNoBids(auction);
    return null;
  }

  const currentRound = await ensureCurrentRound(auction);
  const round = await claimRoundClose(currentRound._id);
  if (!round) return null; // already closed

  const auctionData = activeAuctions && activeAuctions.get(auctionId);
  const endTime = (auctionData && auctionData.endTime) || auction.auctionEndDate;
  let reportTriggered = false;

  try {
    let winningBidAmount = null;
    let winnerId = null;
    let winnerName = null;

    if (auction.currentBid && auction.currentBidder) {
      winningBidAmount = auction.currentBid;
      winnerId = auction.currentBidder;
      const winnerUser = await User.findById(winnerId).select('name');
      winnerName = winnerUser ? winnerUser.name : 'Unknown';
      console.log(`🏆 Winner determined: ${winnerName} (${winnerId}) with bid $${winningBidAmount}`);
    } else {
      console.log('❌ No winner - auction ended with no bids');
    }

    // Record the round's result and registration snapshot before the report
    // is built from it.
    await fillRoundResult(round, auction, {
      highestBid: winningBidAmount,
      winnerId,
      winnerName
    });

    await Product.findByIdAndUpdate(auctionId, {
      currentBid: winningBidAmount,
      currentBidder: winnerId,
      status: "pending"
    });

    // Email the full closed-auction report (one PDF with the Terms &
    // Conditions, plus Excel) to every assigned seller. Fires whether or not
    // there was a winning bid (with no bids only the Terms PDF is attached).
    // Fire-and-forget — the sender swallows its own errors and never
    // blocks finalization.
    reportTriggered = true;
    sendAuctionClosedSellerReport(auctionId, round._id)
      .catch(err => console.error('Seller auction-closed report error:', err));

    // Send result emails to all bidders (fire-and-forget)
    if (winnerId) {
      ManualBid.distinct('userId', { auctionId, roundId: round._id })
        .then(async (bidderIds) => {
          if (!bidderIds || bidderIds.length === 0) return;

          const bidders = await User.find({ _id: { $in: bidderIds } })
            .select('name email')
            .lean();

          const propertyAddress = [auction.street, auction.city, auction.state]
            .filter(Boolean)
            .join(', ');

          const auctionLink = `https://www.vihara.ai/auction-bid/${auctionId}`;

          for (const bidder of bidders) {
            if (!bidder.email) continue;

            const isWinner = bidder._id.toString() === winnerId.toString();

            const html = isWinner
              ? getAuctionWonEmailTemplate({
                name: bidder.name || 'Bidder',
                propertyAddress,
                winningBid: winningBidAmount,
                auctionLink
              })
              : getAuctionLostEmailTemplate({
                name: bidder.name || 'Bidder',
                propertyAddress,
                winningBid: winningBidAmount,
                winnerName,
                auctionLink
              });

            const subject = isWinner
              ? `🎉 You were the highest bidder for ${propertyAddress}`
              : `Auction ended for ${propertyAddress}`;

            // sendEmail(bidder.email, bidder.name, subject, html);
          }
        })
        .catch(err => console.error('Auction result emails error:', err));
    }

    if (auctionData) {
      auctionData.auctionStatus = "ended";
      auctionData.winningBid = winningBidAmount;
      auctionData.winningBidder = winnerId;
      auctionData.winnerName = winnerName;
    }

    const finalResults = {
      auctionStatus: "ended",
      hasWinner: !!winnerId,
      winningBid: winningBidAmount,
      winningBidder: winnerId,
      winnerName: winnerName,
      currentBidder: winnerId ? { id: winnerId, name: winnerName } : null,
      endTime,                                    // frontend expects endTime
      participants: (auctionData && auctionData.participants) || 0,
      recentBids: (auctionData && auctionData.recentBids) || []
    };

    console.log('📢 Broadcasting final results to all clients:', finalResults);
    if (io) io.to(auctionId).emit('auction-ended', finalResults);
    return finalResults;

  } catch (error) {
    console.error('Error finalizing auction:', error);

    // Nothing was sent yet — release the claim so auctionCloseJob retries it.
    if (!reportTriggered) {
      await releaseRoundClose(round._id)
        .catch(err => console.error('Failed to release auction close claim:', err));
      return null;
    }

    if (auctionData) auctionData.auctionStatus = "ended";
    if (io) {
      io.to(auctionId).emit('auction-ended', {
        auctionStatus: "ended",
        hasWinner: false,
        winningBid: null,
        winningBidder: null,
        winnerName: null,
        currentBidder: null,
        endTime                                   // frontend expects endTime
      });
    }
    return null;
  }
}

// ─────────────────────────────────────────────────────────────────────────────

// ─── Admin Helper: Broadcast active users list to all admins in a room ──────────

function getActiveUsersFromRoom(auctionId) {
  const roomSockets = io.sockets.adapter.rooms.get(auctionId);
  if (!roomSockets) return [];

  const seen = new Set();
  const usersList = [];

  for (const socketId of roomSockets) {
    const s = io.sockets.sockets.get(socketId);
    if (!s) continue;
    if (hasAdminPanel(s.user) || s.user?.role === 'seller') continue;
    if (seen.has(s.userId)) continue; // deduplicate multi-tab users
    seen.add(s.userId);
    usersList.push({ userId: s.userId, name: s.user?.name || 'Unknown', email: s.user?.email || '' });
  }

  return usersList;
}

function broadcastActiveUsersToAdmin(auctionId) {
  const roomSockets = io.sockets.adapter.rooms.get(auctionId);
  if (!roomSockets) return;

  const usersList = getActiveUsersFromRoom(auctionId);

  for (const socketId of roomSockets) {
    const s = io.sockets.sockets.get(socketId);
    if (s && hasAdminPanel(s.user)) {
      s.emit('active-users-update', { auctionId, users: usersList });
    }
  }
}

// ─── Admin Helper: Notify vin@vihara.ai on new bid ───────────────────────────

function notifyAdminOnBid({ auctionId, bidderName, bidAmount, auctionData }) {
  try {
    const formattedAmount = `$${Number(bidAmount).toLocaleString('en-US')}`;
    const subject = `New Bid Placed — ${formattedAmount}`;
    const html = getAdminBidNotificationEmail({
      bidderName,
      bidAmount,
      auctionId,
      currentBid: auctionData?.currentBid || bidAmount,
      participants: auctionData?.participants
    });
    sendEmail('vin@vihara.ai', 'Vihara Admin', subject, html);
  } catch (err) {
    console.error('Admin bid notification error:', err);
  }
}

// ─────────────────────────────────────────────────────────────────────────────

function registerSocketHandlers(socket) {
  socket.on('join-auction', async (auctionId) => {
    try {
      if (!rateLimiter.isAllowed(socket.userId, 'join-auction', auctionId)) {
        socket.emit('auction-error', 'Please wait before joining another auction');
        return;
      }

      // Admin bypass — skip registration check
      const isAdmin = hasAdminPanel(socket.user);
      
      if (!isAdmin) {
        const testProduct = await Product.findOne({
          _id: auctionId,
          isTestProperty: true
        }).select('allowedTestUsers').lean();

        if (testProduct) {
          const allowed = Array.isArray(testProduct.allowedTestUsers) &&
            testProduct.allowedTestUsers.includes(socket.user?.email);

          if (!allowed) {
            socket.emit('auction-error', 'You do not have access to this auction');
            return;
          }
        }
      }
      // Seller bypass — skip registration check if this seller is assigned to
      // the property. A property can have multiple sellers (sellerIds array);
      // Mongoose matches array membership against a single id.
      const isSeller = !isAdmin && await Product.exists({
        _id: auctionId,
        sellerIds: socket.userId
      });

      if (!isAdmin && !isSeller) {
        const registration = await AuctionRegistration.findOne({
          userId: socket.userId,
          auctionId: auctionId,
          status: 'approved'
        });

        if (!registration) {
          socket.emit('auction-error', 'You do not have access to this auction');
          return;
        }
      }

      socket.join(auctionId);

      const isFirstJoin = !userAuctions.get(socket.userId).has(auctionId);
      userAuctions.get(socket.userId).add(auctionId);

      console.log(`User ${socket.userId} joined auction: ${auctionId} (First join: ${isFirstJoin})`);

      if (!activeAuctions.has(auctionId)) {
        const auction = await Product.findById(auctionId);
        if (!auction) {
          socket.emit('auction-error', 'Auction not found');
          return;
        }

        const highestBid = await BidsManager.getHighestBid(auctionId);

        let currentBidAmount = auction.currentBid;
        let currentBidder = null;
        if (highestBid) {
          currentBidAmount = highestBid.amount;
          const bidderUser = await User.findById(highestBid.userId).select('name');
          if (bidderUser) {
            currentBidder = {
              id: highestBid.userId,
              name: bidderUser.name || 'Unknown'
            };
          }
        }

        const recentBids = await BidsManager.getRecentBids(auctionId);
        const now = new Date();
        // Read from DB field auctionEndDate, store in memory as endTime (frontend expects endTime)
        const endTime = new Date(auction.auctionEndDate);
        const auctionStatus = now > endTime ? "ended" : "active";

        activeAuctions.set(auctionId, {
          currentBid: currentBidAmount,
          currentBidder: currentBidder,
          participants: 0,
          recentBids: recentBids,
          endTime: endTime,             // frontend expects endTime
          auctionStatus: auctionStatus,
          startBid: auction.startBid,
          activeUsers: new Map()        // userId -> { name }
        });

        // Schedule last-hour reminder when auction is first loaded into memory
        if (auctionStatus === 'active') {
          scheduleLastHourReminder(auctionId, endTime);
        }

        // Pre-populate activeUsers from any sockets already in this room
        const existingRoom = io.sockets.adapter.rooms.get(auctionId);
        if (existingRoom) {
          for (const socketId of existingRoom) {
            const s = io.sockets.sockets.get(socketId);
            if (s && !hasAdminPanel(s.user) && s.user?.role !== 'seller') {
              activeAuctions.get(auctionId).activeUsers.set(s.userId, { name: s.user?.name || 'Unknown' });
            }
          }
        }
      }

      // Admins and sellers are observers — don't increment participant count
      if (isFirstJoin && !isAdmin && !isSeller) {
        const auctionData = activeAuctions.get(auctionId);
        auctionData.participants += 1;
        auctionData.activeUsers.set(socket.userId, { name: socket.user?.name || 'Unknown' });
        activeAuctions.set(auctionId, auctionData);
      }

      socket.emit('auction-status', activeAuctions.get(auctionId));

      if (isFirstJoin && !isAdmin && !isSeller) {
        const now = Date.now();
        const lastBroadcast = lastBroadcastTime.get(`participants:${auctionId}`) || 0;
        if (now - lastBroadcast > BROADCAST_THROTTLE) {
          const auctionData = activeAuctions.get(auctionId);
          io.to(auctionId).emit('participant-update', { count: auctionData.participants });
          lastBroadcastTime.set(`participants:${auctionId}`, now);
        }

        // Emit updated active users list to all admins in this auction room
        broadcastActiveUsersToAdmin(auctionId);
      }

      // If admin just joined, send them the current active users list immediately
      if (isAdmin) {
        const usersList = getActiveUsersFromRoom(auctionId);
        socket.emit('active-users-update', { auctionId, users: usersList });
      }

      const freshAuctionData = activeAuctions.get(auctionId);
      const bidLimits = await BidsManager.calculateMinimumBids(auctionId, freshAuctionData.currentBid || freshAuctionData.startBid);
      socket.emit('min-bid-update', bidLimits);
    } catch (error) {
      console.error('Error joining auction:', error);
      socket.emit('auction-error', 'Failed to join auction');
    }
  });

  socket.on('place-bid', async (data, callback) => {
    const session = await mongoose.startSession();
    session.startTransaction();
    let transactionCommitted = false;
    const key = `${socket.userId}:${data.auctionId}`;
    const lastBidTime = userBidThrottle.get(key) || 0;
    const now = Date.now();

    if (now - lastBidTime < COOLDOWN) {
      callback({ success: false, error: 'Wait before placing next bid' });
      return;
    }
    userBidThrottle.set(key, now);
    try {
      const { auctionId, bidAmount } = data;

      if (!auctionId || !bidAmount) {
        callback({ success: false, error: 'Invalid bid data' });
        return;
      }

      if (typeof bidAmount !== 'number' || !Number.isFinite(bidAmount)) {
        callback({ success: false, error: 'Bid amount must be a valid number' });
        return;
      }

      if (bidAmount <= 0) {
        callback({ success: false, error: 'Bid amount must be positive' });
        return;
      }

      if (!mongoose.Types.ObjectId.isValid(auctionId)) {
        callback({ success: false, error: 'Invalid auction ID' });
        return;
      }

      const isApproved = await AuctionRegistration.exists({
        userId: socket.userId,
        auctionId: auctionId,
        status: 'approved'
      });

      if (!isApproved) {
        callback({ success: false, error: 'You are not approved to bid on this auction' });
        return;
      }

      const auctionData = activeAuctions.get(auctionId);
      const auction = await Product.findById(auctionId);
      if (!auction) {
        callback({ success: false, error: 'Auction not found' });
        return;
      }

      const Timenow = new Date();
      if (auction.auctionStartDate && Timenow < new Date(auction.auctionStartDate)) {
        callback({ success: false, error: 'Auction has not started yet' });
        return;
      }
      if (Timenow > new Date(auction.auctionEndDate)) {
        callback({ success: false, error: 'Auction has ended' });
        return;
      }

      console.log(auction.currentBid, bidAmount);
      if (bidAmount <= auction.currentBid) {
        callback({ success: false, error: 'Bid must be higher than current bid' });
        return;
      }

      const newManualBid = await BidsManager.createManualBid(auctionId, socket.userId, bidAmount, session);
      const autoBidResult = await BidsManager.processAutoBids(auctionId, bidAmount, socket.userId, session);

      await session.commitTransaction();
      transactionCommitted = true;

      callback({ success: true, bidId: newManualBid._id, amount: bidAmount });
      trackBid(auction, socket.user, { amount: bidAmount, bidId: newManualBid._id });

      const newBid = {
        currentBid: bidAmount,
        currentBidder: { id: socket.userId, name: socket.user.name },
        timestamp: newManualBid.createdAt.toISOString(),
        isAutoBid: false
      };

      auctionData.currentBid = bidAmount;
      auctionData.currentBidder = newBid.currentBidder;
      auctionData.recentBids = [newBid, ...auctionData.recentBids].slice(0, 50);
      activeAuctions.set(auctionId, auctionData);

      io.to(auctionId).emit('bid-update', newBid);

      // Notify admin about new bid (fire-and-forget)
      notifyAdminOnBid({
        auctionId,
        bidderName: socket.user?.name || 'Unknown',
        bidAmount: bidAmount,
        auctionData
      });

      if (autoBidResult) {
        const autoBidder = await User.findById(autoBidResult.userId).select('name');
        const autoBidUpdate = {
          currentBid: autoBidResult.amount,
          currentBidder: { id: autoBidResult.userId, name: autoBidder?.name || 'Unknown' },
          timestamp: new Date().toISOString(),
          isAutoBid: true
        };

        auctionData.currentBid = autoBidResult.amount;
        auctionData.currentBidder = autoBidUpdate.currentBidder;
        auctionData.recentBids = [autoBidUpdate, ...auctionData.recentBids].slice(0, 50);
        activeAuctions.set(auctionId, auctionData);

        io.to(auctionId).emit('bid-update', autoBidUpdate);
      }

      const nowTime = new Date();
      const endTime = new Date(auctionData.endTime);  // read from memory as endTime
      const timeLeftMs = endTime - nowTime;

      if (timeLeftMs > 0 && timeLeftMs < 5 * 60 * 1000) {
        const newEndTime = new Date(endTime.getTime() + 5 * 60 * 1000);
        auctionData.endTime = newEndTime;              // keep in memory as endTime
        activeAuctions.set(auctionId, auctionData);

        await Product.findByIdAndUpdate(auctionId, {
          auctionEndDate: newEndTime,                  // save to DB as auctionEndDate
          $inc: { auctionExtensionCount: 1 }
        });

        io.to(auctionId).emit('auction-extended', { endTime: newEndTime.toISOString() });
      }

      const bidLimits = await BidsManager.calculateMinimumBids(auctionId, auctionData.currentBid);
      io.to(auctionId).emit('min-bid-update', bidLimits);

    } catch (error) {
      if (!transactionCommitted) {
        await session.abortTransaction();
      }
      const isWriteConflict =
        error.code === 112 ||
        (error.errorLabels && error.errorLabels.includes('TransientTransactionError'));

      const friendlyMessage = isWriteConflict
        ? 'Another user bid was just placed. Please try again.'
        : error.message;

      callback({ success: false, error: friendlyMessage });
      console.error('Bid error:', error);
    } finally {
      await session.endSession();
    }
  });

  // Browsers ping this every second while an auction page is open. The time
  // left is worked out here from the server's own end time; the number the
  // browser sends is ignored, so nobody can push a fake countdown to the room.
  socket.on('auction-timer', async (data) => {
    const auctionId = data && typeof data.auctionId === 'string' ? data.auctionId : null;
    if (!auctionId || !socket.rooms.has(auctionId)) return; // only sockets that joined this auction

    const now = Date.now();
    const lastBroadcast = lastBroadcastTime.get(`timer:${auctionId}`) || 0;

    if (!rateLimiter.isAllowed(socket.userId, 'auction-timer', auctionId)) {
      return;
    }

    const auctionData = activeAuctions.get(auctionId);
    if (!auctionData || !auctionData.endTime) return;
    const timeLeft = new Date(auctionData.endTime).getTime() - now;

    if (now - lastBroadcast > BROADCAST_THROTTLE) {
      socket.to(auctionId).emit('timer-update', Math.max(0, timeLeft));
      lastBroadcastTime.set(`timer:${auctionId}`, now);

      {
        let newStatus = auctionData.auctionStatus;

        if (timeLeft <= 0) {
          if (auctionData.auctionStatus !== "ended") {
            console.log('🎯 Auction ending, finalizing winner...');
            await finalizeAuction(auctionId);
          }
          // finalizeAuction marks the in-memory auction "ended" once the DB close
          // succeeds. If this browser's clock ran ahead of the real end time the
          // status is left alone — auctionCloseJob closes it within a minute.
          newStatus = auctionData.auctionStatus;
        } else {
          newStatus = "active";
        }

        if (newStatus !== auctionData.auctionStatus) {
          auctionData.auctionStatus = newStatus;
          activeAuctions.set(auctionId, auctionData);
          if (newStatus !== "ended") {
            io.to(auctionId).emit('auction-status', auctionData);
          }
        }
      }
    }
  });

  socket.on('leave-auction', (auctionId) => {
    if (!rateLimiter.isAllowed(socket.userId, 'leave-auction', auctionId)) {
      return;
    }
    handleLeaveAuction(socket, auctionId);
  });

  // Admin: update auction dates in memory when dates change via REST API
  // This is also useful if admin is connected via socket and wants real-time ack
  socket.on('admin-sync-auction-dates', (data) => {
    if (!hasAdminPanel(socket.user)) return;

    const { auctionId, auctionStartDate, auctionEndDate } = data;
    if (!auctionId) return;

    const auctionData = activeAuctions.get(auctionId);
    if (auctionData) {
      if (auctionEndDate) {
        auctionData.endTime = new Date(auctionEndDate);
        activeAuctions.set(auctionId, auctionData);

        // Reschedule last-hour reminder with the new end time
        scheduleLastHourReminder(auctionId, auctionData.endTime);
      }
    }

    // Broadcast updated dates to all room participants
    io.to(auctionId).emit('auction-dates-updated', {
      auctionStartDate: auctionStartDate ? new Date(auctionStartDate) : undefined,
      auctionEndDate: auctionEndDate ? new Date(auctionEndDate) : undefined,
      endTime: auctionEndDate ? new Date(auctionEndDate) : undefined
    });
  });

  socket.on('disconnect', () => {
    console.log(`User disconnected: ${socket.userId} (Socket ID: ${socket.id})`);

    if (userSocketsMap.has(socket.userId)) {
      userSocketsMap.get(socket.userId).delete(socket.id);

      if (userSocketsMap.get(socket.userId).size === 0) {
        userSocketsMap.delete(socket.userId);

        if (userAuctions.has(socket.userId)) {
          const userRooms = userAuctions.get(socket.userId);
          for (const auctionId of userRooms) {
            handleParticipantLeave(socket.userId, auctionId);
          }
          userAuctions.delete(socket.userId);
        }

        for (const [key] of userBidThrottle.entries()) {
          if (key.startsWith(`${socket.userId}:`)) {
            userBidThrottle.delete(key);
          }
        }
      }
    }
  });
}

function handleLeaveAuction(socket, auctionId) {
  if (userAuctions.has(socket.userId) && userAuctions.get(socket.userId).has(auctionId)) {
    userAuctions.get(socket.userId).delete(auctionId);
    socket.leave(auctionId);

    const userHasOtherSocketsInAuction = Array.from(io.sockets.sockets.values())
      .some(s => s.id !== socket.id && s.userId === socket.userId && s.rooms.has(auctionId));

    if (!userHasOtherSocketsInAuction) {
      handleParticipantLeave(socket.userId, auctionId);
    }
  }
}

function handleParticipantLeave(userId, auctionId) {
  const auctionData = activeAuctions.get(auctionId);
  if (auctionData) {
    auctionData.participants = Math.max(0, auctionData.participants - 1);
    auctionData.activeUsers.delete(userId);
    activeAuctions.set(auctionId, auctionData);

    const now = Date.now();
    const lastBroadcast = lastBroadcastTime.get(`participants:${auctionId}`) || 0;

    if (now - lastBroadcast > BROADCAST_THROTTLE) {
      io.to(auctionId).emit('participant-update', { count: auctionData.participants });
      lastBroadcastTime.set(`participants:${auctionId}`, now);
    }

    // Notify admins about updated active users list
    broadcastActiveUsersToAdmin(auctionId);
  }
}
// A new auction round started for this property: drop the finished round's
// in-memory state (the next join reloads it from the database) and tell anyone
// still on the page.
const resetAuctionRoom = (auctionId, { auctionStartDate, auctionEndDate } = {}) => {
  const id = String(auctionId);
  if (reminderTimeouts.has(id)) {
    clearTimeout(reminderTimeouts.get(id));
    reminderTimeouts.delete(id);
  }
  if (activeAuctions) activeAuctions.delete(id);
  if (io) {
    io.to(id).emit('auction-restarted', {
      auctionStartDate: auctionStartDate || null,
      auctionEndDate: auctionEndDate || null,
      endTime: auctionEndDate || null
    });
  }
};

const syncAuctionEndTime = (auctionId, auctionEndDate) => {
  const auctionData = activeAuctions.get(auctionId);
  if (!auctionData) return; // not in memory yet — next join will fetch fresh from DB
  if (auctionEndDate) {
    auctionData.endTime = new Date(auctionEndDate);
    activeAuctions.set(auctionId, auctionData);
    scheduleLastHourReminder(auctionId, auctionData.endTime);
  }
};
const syncAuctionStartBid = (auctionId, { startBid, currentBid } = {}) => {
  const auctionData = activeAuctions.get(auctionId);
  if (!auctionData) return; // not live in memory — next join reads fresh from DB
  if (typeof startBid === 'number') auctionData.startBid = startBid;
  if (typeof currentBid === 'number') auctionData.currentBid = currentBid;
  activeAuctions.set(auctionId, auctionData);
};

// Apply a settled auto-bid result to in-memory state and broadcast it to the room.
// Called from HTTP controllers (e.g. enabling auto-bidding) so the live auction
// stays in sync with the database. Safe to call when the auction isn't in memory
// or when there is no result — it will still refresh the minimum-bid limits.
const broadcastAutoBidResult = async (auctionId, autoBidResult, fallbackCurrentBid) => {
  if (!io) return; // sockets not initialized yet — DB is already the source of truth

  const auctionData = activeAuctions.get(auctionId);

  if (autoBidResult) {
    let bidderName = 'Unknown';
    try {
      const bidderUser = await User.findById(autoBidResult.userId).select('name');
      bidderName = bidderUser?.name || 'Unknown';
    } catch (err) {
      console.error('broadcastAutoBidResult: failed to load bidder name', err);
    }

    const update = {
      currentBid: autoBidResult.amount,
      currentBidder: { id: autoBidResult.userId, name: bidderName },
      timestamp: new Date().toISOString(),
      isAutoBid: true
    };

    if (auctionData) {
      auctionData.currentBid = autoBidResult.amount;
      auctionData.currentBidder = update.currentBidder;
      auctionData.recentBids = [update, ...(auctionData.recentBids || [])].slice(0, 50);
      activeAuctions.set(auctionId, auctionData);
    }

    io.to(auctionId).emit('bid-update', update);
  }

  const refBid =
    (autoBidResult && autoBidResult.amount) ||
    (auctionData && auctionData.currentBid) ||
    fallbackCurrentBid;

  try {
    const bidLimits = await BidsManager.calculateMinimumBids(auctionId, refBid);
    io.to(auctionId).emit('min-bid-update', bidLimits);
  } catch (err) {
    console.error('broadcastAutoBidResult: failed to compute min bids', err);
  }
};

module.exports = {
  initializeHandlers,
  registerSocketHandlers,
  finalizeAuction,
  resetAuctionRoom,
  syncAuctionEndTime,
  syncAuctionStartBid,
  broadcastAutoBidResult
};
