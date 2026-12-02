const express = require("express");
const { isAuthenticated, authorizeRoles, onlyRealAdmins } = require("../../middleware/auth");
const {
  CreateAdmin,
  updateUserRole,
  deleteUser,
  getAllUsers,
  getAuctionBids,
  updateAuctionDates,
  updateAuctionStatus,
  setAuctionArchived,
  updateAuctionStartBid,
  updateAuctionReservePrice,
  startNewAuction,
  getAuctionsWithSellers,
  assignSeller,
  unassignSeller,
  inviteSeller,
  getBanks,
  assignBank,
  unassignBank,
  renameBank,
  deleteBank
} = require("../../controller/users/adminController");
const {
  getAllRegistrations,
  getRegistrationProperties,
  updateRegistrationStatus,
  deleteRegistration,
  getRegistrationActivity,
  getGovernmentIdLink,
} = require("../../controller/bidding/auctionRegistrationController");
const {
  adminGetRealtors,
  adminGetRealtor,
  adminUpdateRealtorStatus,
  adminAssignProperty,
  adminUnassignProperty,
  adminGetPropertyRequests,
  adminReviewPropertyRequest,
  adminGetRealtorRegistrations,
  adminGetAllReferrals
} = require("../../controller/users/realtorController");
const {
  adminListSubmissions,
  adminGetSubmission,
  adminApproveSubmission,
  adminRequestChanges,
  adminRejectSubmission,
  adminUpdateSubmission,
  adminRevertSubmission
} = require("../../controller/property/propertySubmissionController");

const router = express.Router();

// Admin user management routes. Creating admins, changing roles and deleting users are for real
// admins only, never an editor with admin dashboard access (utils/adminAccess.js).
router.get(
  "/users",
  isAuthenticated,
  authorizeRoles("admin"),
  getAllUsers
);

router.post(
  "/register-admin",
  isAuthenticated,
  onlyRealAdmins,
  CreateAdmin
);

router.put(
  "/user/:id/role",
  isAuthenticated,
  onlyRealAdmins,
  updateUserRole
);

router.delete(
  "/user/:id",
  isAuthenticated,
  onlyRealAdmins,
  deleteUser
);

router.get(
  "/user/:id/government-id",
  isAuthenticated,
  authorizeRoles("admin"),
  getGovernmentIdLink
);

// Auction registration routes
router.get(
  "/auction-registrations/properties",
  isAuthenticated,
  authorizeRoles("admin"),
  getRegistrationProperties
);

router.get(
  "/auction-registrations",
  isAuthenticated,
  authorizeRoles("admin"),
  getAllRegistrations
);

router.put(
  "/auction-registration/:id",
  isAuthenticated,
  authorizeRoles("admin"),
  updateRegistrationStatus
);

router.get(
  "/auction-registration/:id/activity",
  isAuthenticated,
  authorizeRoles("admin"),
  getRegistrationActivity
);

router.delete(
  "/auction-registration/:id",
  isAuthenticated,
  authorizeRoles("admin"),
  deleteRegistration
);

// Auction bids route
router.get(
  "/auction/:auctionId/bids",
  isAuthenticated,
  authorizeRoles("admin"),
  getAuctionBids
);


router.put('/auction/:auctionId/dates',
  isAuthenticated,
  authorizeRoles("admin"),
  updateAuctionDates
);

router.put('/auction/:auctionId/status',
  isAuthenticated,
  authorizeRoles("admin"),
  updateAuctionStatus);
router.put('/auction/:auctionId/archive',
  isAuthenticated,
  authorizeRoles("admin"),
  setAuctionArchived);
router.put(
  "/auction/:auctionId/start-bid",
  isAuthenticated,
  authorizeRoles("admin"),
  updateAuctionStartBid
);
router.put(
  "/auction/:auctionId/reserve-price",
  isAuthenticated,
  authorizeRoles("admin"),
  updateAuctionReservePrice
);

// Start a new auction for a property whose current auction has ended.
router.post(
  "/auction/:auctionId/new-auction",
  isAuthenticated,
  authorizeRoles("admin"),
  startNewAuction
);

// Seller assignment routes
router.get(
  "/auctions-with-sellers",
  isAuthenticated,
  authorizeRoles("admin"),
  getAuctionsWithSellers
);

router.put(
  "/auction/:auctionId/seller",
  isAuthenticated,
  authorizeRoles("admin"),
  assignSeller
);

// Create (or reuse) a seller account, assign properties, and email the login.
router.post(
  "/sellers/invite",
  isAuthenticated,
  authorizeRoles("admin"),
  inviteSeller
);

router.delete(
  "/auction/:auctionId/seller",
  isAuthenticated,
  authorizeRoles("admin"),
  unassignSeller
);

// Bank assignment routes (one bank per property; a bank is created by name).
router.get(
  "/banks",
  isAuthenticated,
  authorizeRoles("admin"),
  getBanks
);

router.put(
  "/banks/:bankId",
  isAuthenticated,
  authorizeRoles("admin"),
  renameBank
);

router.delete(
  "/banks/:bankId",
  isAuthenticated,
  authorizeRoles("admin"),
  deleteBank
);

router.put(
  "/auction/:auctionId/bank",
  isAuthenticated,
  authorizeRoles("admin"),
  assignBank
);

router.delete(
  "/auction/:auctionId/bank",
  isAuthenticated,
  authorizeRoles("admin"),
  unassignBank
);

// ============================================================================
// Realtor affiliate management routes (Req 1, Req 3, Req 11)
// ============================================================================
router.get(
  "/realtors",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetRealtors
);

router.get(
  "/realtor/:id",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetRealtor
);

router.get(
  "/realtor/:id/registrations",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetRealtorRegistrations
);

router.get(
  "/realtor-referrals",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetAllReferrals
);

router.put(
  "/realtor/:id/status",
  isAuthenticated,
  authorizeRoles("admin"),
  adminUpdateRealtorStatus
);

router.put(
  "/realtor/:id/property",
  isAuthenticated,
  authorizeRoles("admin"),
  adminAssignProperty
);

router.delete(
  "/realtor/:id/property",
  isAuthenticated,
  authorizeRoles("admin"),
  adminUnassignProperty
);

// Realtor property requests
router.get(
  "/realtor-requests",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetPropertyRequests
);

router.put(
  "/realtor-request/:id",
  isAuthenticated,
  authorizeRoles("admin"),
  adminReviewPropertyRequest
);

// ============================================================================
// Realtor property submissions — review queue for realtor self-uploaded
// properties. Approve publishes a real product; request-changes / reject
// bounce it back to the realtor. Static paths first, :id last.
// ============================================================================
router.get(
  "/property-submissions",
  isAuthenticated,
  authorizeRoles("admin"),
  adminListSubmissions
);

router.get(
  "/property-submission/:id",
  isAuthenticated,
  authorizeRoles("admin"),
  adminGetSubmission
);

router.put(
  "/property-submission/:id/approve",
  isAuthenticated,
  authorizeRoles("admin"),
  adminApproveSubmission
);

router.put(
  "/property-submission/:id/request-changes",
  isAuthenticated,
  authorizeRoles("admin"),
  adminRequestChanges
);

router.put(
  "/property-submission/:id/reject",
  isAuthenticated,
  authorizeRoles("admin"),
  adminRejectSubmission
);

router.put(
  "/property-submission/:id/details",
  isAuthenticated,
  authorizeRoles("admin"),
  adminUpdateSubmission
);

router.put(
  "/property-submission/:id/revert",
  isAuthenticated,
  authorizeRoles("admin"),
  adminRevertSubmission
);

module.exports = router;
