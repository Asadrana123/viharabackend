const catchAsyncError = require("./catchAsyncError");
const Errorhandler = require("../utils/errorhandler");
const userModel = require("../model/users/userModel");
const adminModel = require("../model/users/adminModel");

const jwt = require("jsonwebtoken");
const { tokenVersionMatches } = require("../utils/tokenVersion");
const { hasAdminPanel, isRealAdmin } = require("../utils/adminAccess");

const QA_SAFE_METHODS = ["GET", "HEAD", "OPTIONS"];

exports.isAuthenticated = catchAsyncError(async (req, res, next) => {
  // Only accept token from cookies
  const token = req.cookies?.token;
  if (!token) {
    return next(new Errorhandler("Please login to access this resource", 401));
  }

  try {
    // Verify token
    const decodedData = jwt.verify(token, process.env.secret);

    // Fetch user
    req.user = await userModel.findById(decodedData.id);

    if (!req.user) {
      return next(new Errorhandler("User not found", 404));
    }

    // Signed out by a later password change or reset.
    if (!tokenVersionMatches(decodedData, req.user)) {
      req.user = undefined;
      return next(new Errorhandler("Invalid or expired token", 401));
    }

    // QA agent admin sessions may look but never change anything.
    if (req.user.isQaAccount && req.user.role === "admin" && !QA_SAFE_METHODS.includes(req.method)) {
      return next(new Errorhandler("QA agent admin accounts are read-only", 403));
    }

    next();
  } catch (error) {
    console.error("Token verification error:", error);
    return next(new Errorhandler("Invalid or expired token", 401));
  }
});


// Middleware to check if the user has the required role
exports.authorizeRoles = (...roles) => {
  return (req, res, next) => {
    // Check if user exists
    if (!req.user) {
      return next(new Errorhandler("User not authenticated", 401));
    }

    // If role isn't specified, default to 'user'
    const userRole = req.user.role || 'user';

    // An editor with admin dashboard access passes wherever admins do (utils/adminAccess.js).
    const allowed = roles.includes(userRole) || (roles.includes("admin") && hasAdminPanel(req.user));
    if (!allowed) {
      return next(
        new Errorhandler(`Role: ${userRole} is not allowed to access this resource`, 403)
      );
    }

    next();
  };
};

// Real admins only, never an editor with admin dashboard access: who is an admin or an editor
// (creating admins, changing roles, deleting users, the Studio's Editors and Questions pages).
exports.onlyRealAdmins = (req, res, next) => {
  if (!req.user) return next(new Errorhandler("User not authenticated", 401));
  if (!isRealAdmin(req.user)) return next(new Errorhandler("Only an admin can do this.", 403));
  next();
};



exports.optionalAuth = async (req, res, next) => {
    try {
        const token = req.cookies?.token;
        if (!token) return next();

        const decodedData = jwt.verify(token, process.env.secret);
        const user = await userModel.findById(decodedData.id).select('email role adminAccess tokenVersion');
        if (tokenVersionMatches(decodedData, user)) req.user = user;
    } catch {
        // Invalid/expired token — treat as unauthenticated, don't block
    }
    next();
};