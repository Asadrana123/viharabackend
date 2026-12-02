const mongoose = require("mongoose");
const validator = require("validator");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");

const userSchema = new mongoose.Schema({
  userType: {
    type: String,
    enum: ['Buyer', 'Agent'],
    default: 'Buyer'
  },
  role: {
    type: String,
    enum: ['user', 'admin', 'seller', 'editor'],
    default: 'user'
  },
  // A Studio editor who may also use the admin dashboard, switched by a real admin in Studio > Editors.
  // They stay an editor in the Studio (utils/adminAccess.js).
  adminAccess: { type: Boolean, default: false },
  adminAccessBy: { type: String },
  adminAccessAt: { type: Date },
  name: {
    type: String,
    required: [true, "Please Enter User Name"],
    maxLength: [30, "Name cannot exceed 30 characters"],
    minLength: [2, "Name should have more than 4 characters"],
  },
  consents: {
    dataProcessing: {
      granted: {
        type: Boolean,
        default: false
      },
      grantedAt: {
        type: Date
      },
      version: {
        type: String
      }
    }
  },
  last_name: {
    type: String,
    required: [true, "Please Enter Last Name"]
  },
  email: {
    type: String,
    required: [true, "Please Enter User Email"],
    unique: true,
    validate: [validator.isEmail, "Please Enter Valid Email"]
  },
  password: {
    type: String,
    required: [true, "Please Enter Password"],
    minLength: [8, "password should have more than 8 characters"],
    select: false
  },
  // Bumped on password change/reset to sign out older sessions (utils/tokenVersion.js).
  tokenVersion: {
    type: Number,
    default: 0
  },
  businessPhone: {
    type: String,
  },
  // Account used only by the QA agent (see controller/qa/qaAgentController.js
  // createTestSession). Has an unknowable random password, so it can't log in
  // through the site; QA admin accounts are read-only (middleware/auth.js).
  isQaAccount: {
    type: Boolean,
    default: false,
  },
  createdAt: {
    type: Date,
    default: Date.now
  },
  email_verified_at: {
    type: Date,
    default: null
  },
  mobile_verified_at: {
    type: Date,
    default: null,
  },
  updated_at: {
    type: Date,
    default: Date.now
  },
  deleted_at: {
    type: Date,
    default: null
  },
  active: {
    type: Number,
    default: 1
  },
  city: {
    type: String,
  },
  state: {
    type: String,
  },
  // Government ID for auction bidding. Asked for once, on the first auction
  // registration, and reused for every auction after. The file is stored
  // privately on Cloudinary; only uploadedAt is sent to the client. Admins
  // view the file through a short-lived signed link.
  governmentId: {
    publicId: { type: String, select: false },
    resourceType: { type: String, select: false },
    format: { type: String, select: false },
    uploadedAt: { type: Date, default: null },
  },
  savedProperties: [
    {
      type: mongoose.Schema.Types.ObjectId,
      ref: "productModel",
    }
  ],
  resetPasswordToken: String,
  resetPasswordExpire: Date
});

userSchema.pre("save", async function (next) {
  if (this.isModified("password") == false) {
    next();
  }
  this.updated_at = Date.now();
  this.password = await bcrypt.hash(this.password, 10);
});

userSchema.methods.comparePassword = async function (enteredPassword) {
  return await bcrypt.compare(enteredPassword, this.password);
};

userSchema.methods.getJWTToken = function () {
  return jwt.sign({ id: this._id, role: this.role, tv: this.tokenVersion || 0 }, process.env.secret, { expiresIn: process.env.expireTime });
};

userSchema.methods.getResetPasswordToken = function () {
  //generating token
  const resetToken = require('crypto').randomBytes(20).toString('hex');
  //hashing token and adding to userSchema
  this.resetPasswordToken = require("crypto").createHash("sha256").update(resetToken).digest("hex");
  this.resetPasswordExpire = Date.now() + 15 * 60 * 1000;

  return resetToken;
};

module.exports = mongoose.model("userModel", userSchema);
