// controllers/manualBiddingController.js
const catchAsyncError = require("../../middleware/catchAsyncError");
const ErrorHandler = require("../../utils/errorhandler");
const AuctionRegistration = require("../../model/bidding/auctionRegistration");
const Product = require("../../model/property/productModel");
const ManualBid = require("../../model/bidding/manualBiddingModel");
const AutoBidding = require("../../model/bidding/autoBiddingModel");
const User = require("../../model/users/userModel");
const BidsManager = require("../../utils/bidsManager");
const mongoose = require('mongoose');
const { trackBid } = require("../../services/leads/leadEvents");
const withTimeout = require('../../utils/queryTimeoutWrapper');
const AuctionRound = require("../../model/bidding/auctionRoundModel");
const { currentRoundFilter } = require("../../services/bidding/auctionRoundService");

exports.checkAuctionAccess = catchAsyncError(
  async (req, res, next) => {
    const { id } = req.params; // auction ID
    const userId = req.user._id;
    
    console.log(`Checking access for user ${userId} to auction ${id}`);

    // Get auction details
    const auction = await Product.findById(id);
    if (!auction) {
      return res.status(404).json({
        success: false,
        error: "Auction not found"
      });
    }

    // Determine auction end time
    const now = new Date();
    let auctionEnd;

    if (auction.endTime) {
      auctionEnd = new Date(auction.endTime);
    } else {
      auctionEnd = new Date(auction.auctionEndDate);
    }

    console.log('Auction end time determined as:', auctionEnd);

    // Check if auction has ended
    const hasEnded = now > auctionEnd;

    // Check if user is registered and approved for this auction
    const registration = await AuctionRegistration.findOne({
      userId,
      auctionId: id,
      status: 'approved'
    });

    if (!registration) {
      return res.status(200).json({
        success: false,
        error: "You do not have access to this auction"
      });
    }

    // ✅ FIX: Allow access even if auction has ended
    // Users need to see the results screen
    return res.status(200).json({
      success: true,
      message: "You have access to this auction",
      auctionStatus: hasEnded ? 'ended' : 'active', // ✅ Include auction status
      hasEnded: hasEnded // ✅ Inform frontend if auction ended
    });
  }
);
// Create a new manual bid (REST API endpoint)
exports.createManualBid = catchAsyncError(
  async (req, res, next) => {
    const { auctionId, amount } = req.body;
    if (!auctionId || !amount) {
      return next(new ErrorHandler("Missing required fields", 400));
    }
    if (typeof amount !== 'number' || !Number.isFinite(amount)) {
      return next(new ErrorHandler("Bid amount must be a valid number", 400));
    }

    if (amount <= 0) {
      return next(new ErrorHandler("Bid amount must be positive", 400));
    }

    if (!mongoose.Types.ObjectId.isValid(auctionId)) {
      return next(new ErrorHandler("Invalid auction ID format", 400));
    }
    const userId = req.user._id;

    // Check if user is registered for this auction
    const registration = await withTimeout(
      AuctionRegistration.findOne({ userId, auctionId, status: 'approved' }),
      5000
    );
    if (!registration) {
      return next(new ErrorHandler("You do not have access to this auction", 403));
    }

    // Get current auction data
    const auction = await withTimeout(Product.findById(auctionId), 5000);
    if (!auction) {
      return next(new ErrorHandler("Auction not found", 404));
    }

    // Verify auction is active
    const now = new Date();
    const auctionEnd = auction.auctionEndTime || new Date(auction.auctionEndDate);

    if (auction.auctionStartDate && now < new Date(auction.auctionStartDate)) {
      return next(new ErrorHandler("This auction has not started yet", 400));
    }
    if (now > auctionEnd) {
      return next(new ErrorHandler("This auction has ended", 400));
    }

    // Check if bid amount is valid
    const currentBid = auction.currentBid || auction.startBid;
    console.log(currentBid);
    if (amount <= currentBid) {
      return next(new ErrorHandler(`Bid must be higher than current bid (${currentBid})`, 400));
    }

    // Calculate minimum bids
    const bidLimits = await BidsManager.calculateMinimumBids(auctionId, currentBid);
    if (amount < bidLimits.minManualBid) {
      return next(new ErrorHandler(`Minimum bid required is ${bidLimits.minManualBid}`, 400));
    }

    // Create manual bid
    const session = await mongoose.startSession();
    session.startTransaction();

    try {
      const newBid = await BidsManager.createManualBid(auctionId, userId, amount, session);

      const autoBidResult = await BidsManager.processAutoBids(
        auctionId,
        amount,
        userId,
        session
      );

      await session.commitTransaction();
      trackBid(auction, registration, { amount: newBid.amount, bidId: newBid._id });

      return res.status(201).json({
        success: true,
        message: "Bid placed successfully",
        data: {
          bidId: newBid._id,
          amount: newBid.amount,
          createdAt: newBid.createdAt,
          outbid: !!autoBidResult
        }
      });
    } catch (error) {
      await session.abortTransaction();
      console.error("Error placing bid:", error);
      return next(new ErrorHandler("Failed to place bid", 500));
    } finally {
      session.endSession();
    }
  }
);

// Get bid history for an auction
exports.getBidHistory = catchAsyncError(
  async (req, res, next) => {
    const { auctionId } = req.params;
    const { limit = 50, page = 1 } = req.query;
    const userId = req.user._id;

    // Check if user is registered for this auction
    const registration = await AuctionRegistration.findOne({
      userId,
      auctionId,
      status: 'approved'
    });

    if (!registration) {
      return next(new ErrorHandler("You do not have access to this auction", 403));
    }

    // Get manual bids for the current auction round with pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const roundBidFilter = await currentRoundFilter(auctionId);
    const bids = await ManualBid.find(roundBidFilter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));

    // Get total count for pagination
    const totalBids = await ManualBid.countDocuments(roundBidFilter);

    // Format bids for client consumption
    const formattedBids = await BidsManager.formatBidsWithUserInfo(bids);
    return res.status(200).json({
      success: true,
      data: {
        bids: formattedBids,
        pagination: {
          total: totalBids,
          page: parseInt(page),
          limit: parseInt(limit),
          pages: Math.ceil(totalBids / parseInt(limit))
        }
      }
    });
  }
);

// Get bid history for current user across all auctions
exports.getUserBidHistory = catchAsyncError(
  async (req, res, next) => {
    const { limit = 20, page = 1 } = req.query;
    const userId = req.user._id;
    // Get user's bids with pagination
    const skip = (parseInt(page) - 1) * parseInt(limit);
    const bids = await ManualBid.find({ userId })
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit));
    // Get total count for pagination
    const totalBids = await ManualBid.countDocuments({ userId });

    // Rounds these bids belong to, so a bid from an earlier auction round is
    // judged against that round's winner rather than the current leader.
    const roundIds = [...new Set(bids.map(b => b.roundId).filter(Boolean).map(String))];
    const rounds = await AuctionRound.find({ _id: { $in: roundIds } }).select('closedAt winnerId').lean();
    const roundMap = {};
    rounds.forEach(r => { roundMap[String(r._id)] = r; });

    // Format bids with auction info
    const formattedBids = await Promise.all(bids.map(async (bid) => {
      const auction = await Product.findById(bid.auctionId)
        .select('propertyType street city state productName currentBid currentBidder currentRoundId');

      // Determine if this is the winning bid
      const round = bid.roundId ? roundMap[String(bid.roundId)] : null;
      const isCurrentRound = !bid.roundId || !auction ||
        String(bid.roundId) === String(auction.currentRoundId);
      const leaderId = round && round.closedAt
        ? round.winnerId
        : (isCurrentRound && auction ? auction.currentBidder : null);
      const isWinningBid = !!leaderId && leaderId.toString() === userId.toString();
      //&& auction.currentBid === bid.amount;

      return {
        bidId: bid._id,
        amount: bid.amount,
        createdAt: bid.createdAt,
        auction: auction ? {
          id: auction._id,
          name: auction.productName,
          propertyType: auction.propertyType,
          location: `${auction.street}, ${auction.city}, ${auction.state}`
        } : { id: bid.auctionId, name: 'Unknown Auction' },
        isWinningBid
      };
    }));
    return res.status(200).json({
      success: true,
      data: {
        bids: formattedBids,
        pagination: {
          total: totalBids,
          page: parseInt(page),
          limit: parseInt(limit),
          pages: Math.ceil(totalBids / parseInt(limit))
        }
      }
    });
  }
);

// Get current auction status with bidding data
exports.getAuctionBiddingStatus = catchAsyncError(
  async (req, res, next) => {
    const { auctionId } = req.params;
    const userId = req.user._id;

    // Check if user is registered for this auction
    const registration = await AuctionRegistration.findOne({
      userId,
      auctionId,
      status: 'approved'
    });

    if (!registration) {
      return next(new ErrorHandler("You do not have access to this auction", 403));
    }

    // Get auction data
    const auction = await Product.findById(auctionId);
    if (!auction) {
      return next(new ErrorHandler("Auction not found", 404));
    }

    // Get user's auto-bidding settings for the current round
    const autoBidSettings = await AutoBidding.findOne({
      userId,
      ...(await currentRoundFilter(auctionId))
    });

    // Get recent bids
    const recentBids = await BidsManager.getRecentBids(auctionId, 10);

    // Get auction status
    const now = new Date();
    const endTime = auction.auctionEndTime || new Date(auction.auctionEndDate);
    let auctionStatus = "ended";

    if (now < endTime) {
      auctionStatus = "active";
    }

    // Get current bid and bidder info
    const currentBid = auction.currentBid || auction.startBid;
    let currentBidder = null;

    if (auction.currentBidder) {
      const bidderUser = await User.findById(auction.currentBidder).select('name');
      if (bidderUser) {
        currentBidder = {
          id: auction.currentBidder,
          name: bidderUser.name || 'Unknown'
        };
      }
    }

    // Calculate minimum bids
    const bidLimits = await BidsManager.calculateMinimumBids(auctionId, currentBid);

    return res.status(200).json({
      success: true,
      data: {
        auctionStatus,
        endTime,
        currentBid,
        currentBidder,
        minManualBid: bidLimits.minManualBid,
        minAutoBidAmount: bidLimits.minAutoBidAmount,
        isAutoBidding: autoBidSettings?.enabled || false,
        maxAutoBidAmount: autoBidSettings?.maxAmount,
        autoBidIncrement: autoBidSettings?.increment,
        recentBids
      }
    });
  }
);