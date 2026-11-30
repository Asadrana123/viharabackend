// src/controller/careerController.js
const CareerApplication = require("../../model/users/careerModel");
const sendEmail = require("../../utils/sendEmail");
const catchAsyncError = require("../../middleware/catchAsyncError");
const Errorhandler = require("../../utils/errorhandler");
const careerApplicantEmail = require("../../htmlPages/users/careerApplicantEmail");
const careerAdminNotificationEmail = require("../../htmlPages/users/careerAdminNotificationEmail");
const careerMarketingAssignmentEmail = require("../../htmlPages/users/careerMarketingAssignmentEmail");
const careerVideoEditorAssignmentEmail = require("../../htmlPages/users/careerVideoEditorAssignmentEmail");
const careerGrowthAssignmentEmail = require("../../htmlPages/users/careerGrowthAssignmentEmail");
const careerProductManagerAssignmentEmail = require("../../htmlPages/users/careerProductManagerAssignmentEmail");
const careerProductMarketingAssignmentEmail = require("../../htmlPages/users/careerProductMarketingAssignmentEmail");
const path = require("path");
const { ROLE_LABELS } = require("../../config/careerRoles");

// ─── Constants ───────────────────────────────────────────────────────────────
// Marketing Manager applicants get the take-home assignment instead of the
// generic confirmation email.
const MARKETING_ASSIGNMENT_PDF = path.join(
  __dirname,
  "../../assets/careers/Vihara_Performance_Marketing_Assignment.pdf"
);

// Growth Manager applicants get the "buyer growth engine" take-home.
const GROWTH_ASSIGNMENT_PDF = path.join(
  __dirname,
  "../../assets/careers/Vihara_Growth_Lead_Assignment.pdf"
);

// Product Manager applicants get the 48-hour take-home.
const PRODUCT_MANAGER_ASSIGNMENT_PDF = path.join(
  __dirname,
  "../../assets/careers/Vihara_Product_Manager_Assignment.pdf"
);

// Video Editor (AI) applicants get the 15-second investor ad take-home.
const VIDEO_EDITOR_ASSIGNMENT_PDF = path.join(
  __dirname,
  "../../assets/careers/Vihara_Video_Editor_Assignment.pdf"
);

// Product Marketing Manager applicants get the "Buy-Box Match" launch take-home.
const PMM_ASSIGNMENT_PDF = path.join(
  __dirname,
  "../../assets/careers/Vihara_PMM_Assignment.pdf"
);

// ─── Submit application (public) ────────────────────────────────────────────
exports.submitApplication = catchAsyncError(async (req, res, next) => {
  const {
    role,
    firstName,
    lastName,
    email,
    phone,
    linkedinUrl,
    portfolioUrl,
    resumeLink,
    introVideoUrl,
    workSamples,
    technicalSkills,
    mernAndFigmaRating,
    proudProject,
    freeTimeLearning,
    admirePerson,
    worldClassSkill,
    controversialOpinion,
    currentExpectedCTC,
    availableImmediately,
    comfortableSchedule,
    joinImmediately,
    successfulCampaign,
    creativeGrowthStrategy,
  } = req.body;

  if (!ROLE_LABELS[role]) {
    return next(new Errorhandler("Invalid role specified", 400));
  }

  const application = await CareerApplication.create({
    role,
    firstName,
    lastName,
    email,
    phone,
    linkedinUrl,
    portfolioUrl,
    resumeLink,
    introVideoUrl: introVideoUrl || "",
    workSamples: workSamples || "",
    technicalSkills: technicalSkills || "",
    mernAndFigmaRating: mernAndFigmaRating || "",
    proudProject,
    freeTimeLearning,
    admirePerson,
    worldClassSkill,
    controversialOpinion,
    currentExpectedCTC,
    availableImmediately,
    comfortableSchedule,
    joinImmediately,
    successfulCampaign: successfulCampaign || "",
    creativeGrowthStrategy: creativeGrowthStrategy || "",
  });

  const roleLabel = ROLE_LABELS[role];

  // Confirmation to applicant (Marketing Manager and Video Editor get their
  // assignment instead)
  if (role === "video-editor") {
    sendEmail(
      email,
      firstName,
      "Vihara Video Editor (AI) - Your Assignment",
      careerVideoEditorAssignmentEmail(firstName),
      [
        {
          filename: "Vihara - Video Editor (AI) Assignment.pdf",
          path: VIDEO_EDITOR_ASSIGNMENT_PDF,
          contentType: "application/pdf",
        },
      ]
    );
  } else if (role === "marketing-manager") {
    sendEmail(
      email,
      firstName,
      "Vihara Performance/Growth Marketing Manager - Your Assignment",
      careerMarketingAssignmentEmail(firstName),
      [
        {
          filename: "Vihara - Performance/Growth Marketing Manager Assignment.pdf",
          path: MARKETING_ASSIGNMENT_PDF,
          contentType: "application/pdf",
        },
      ]
    );
  } else if (role === "growth-manager") {
    sendEmail(
      email,
      firstName,
      "Vihara Growth Manager - Your Assignment",
      careerGrowthAssignmentEmail(firstName),
      [
        {
          filename: "Vihara - Growth Manager Assignment.pdf",
          path: GROWTH_ASSIGNMENT_PDF,
          contentType: "application/pdf",
        },
      ]
    );
  } else if (role === "product-manager") {
    sendEmail(
      email,
      firstName,
      "Vihara Product Manager - Your Assignment",
      careerProductManagerAssignmentEmail(firstName),
      [
        {
          filename: "Vihara - Product Manager Assignment.pdf",
          path: PRODUCT_MANAGER_ASSIGNMENT_PDF,
          contentType: "application/pdf",
        },
      ]
    );
  } else if (role === "product-marketing-manager") {
    sendEmail(
      email,
      firstName,
      "Vihara Product Marketing Manager - Your Assignment",
      careerProductMarketingAssignmentEmail(firstName),
      [
        {
          filename: "Vihara - Product Marketing Manager Assignment.pdf",
          path: PMM_ASSIGNMENT_PDF,
          contentType: "application/pdf",
        },
      ]
    );
  } else {
    sendEmail(
      email,
      firstName,
      `Application Received — ${roleLabel} at Vihara`,
      careerApplicantEmail(firstName, roleLabel)
    );
  }


  res.status(201).json({
    success: true,
    message: "Application submitted successfully",
  });
});

// ─── Get all applications (admin) ───────────────────────────────────────────
exports.getAllApplications = catchAsyncError(async (req, res, next) => {
  const { role, status, page = 1, limit = 20 } = req.query;

  const filter = {};
  if (role) filter.role = role;
  if (status) filter.status = status;

  const skip = (Number(page) - 1) * Number(limit);

  const [applications, total] = await Promise.all([
    CareerApplication.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(Number(limit))
      .lean(),
    CareerApplication.countDocuments(filter),
  ]);

  res.status(200).json({
    success: true,
    total,
    page: Number(page),
    applications,
  });
});

// ─── Get single application (admin) ─────────────────────────────────────────
exports.getApplication = catchAsyncError(async (req, res, next) => {
  const application = await CareerApplication.findById(req.params.id);
  if (!application) {
    return next(new Errorhandler("Application not found", 404));
  }
  res.status(200).json({ success: true, application });
});

// ─── Update application status (admin) ──────────────────────────────────────
exports.updateApplicationStatus = catchAsyncError(async (req, res, next) => {
  const { status, adminNotes } = req.body;

  const application = await CareerApplication.findByIdAndUpdate(
    req.params.id,
    { status, adminNotes },
    { new: true, runValidators: true }
  );

  if (!application) {
    return next(new Errorhandler("Application not found", 404));
  }

  res.status(200).json({ success: true, application });
});
