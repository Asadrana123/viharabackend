// src/htmlPages/users/careerVideoEditorAssignmentEmail.js
// Sent to Video Editor (AI) applicants instead of the generic confirmation.
// The assignment PDF is attached by careerController (see VIDEO_EDITOR_ASSIGNMENT_PDF).
// Candidates submit by emailing a Drive folder link to info@vihara.ai, as the PDF asks.

/**
 * @param {string} firstName
 * @returns {string} HTML string
 */
const careerVideoEditorAssignmentEmail = (firstName) => {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Vihara Video Editor (AI) - Your Assignment</title>
</head>
<body style="margin:0;padding:0;font-family:Arial,'Helvetica Neue',Helvetica,sans-serif;background-color:#ffffff;">
  <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%" style="max-width:600px;margin:0 auto;">

    <!-- Logo -->
    <tr>
      <td align="center" style="padding:30px 40px;">
        <img src="https://res.cloudinary.com/drm9blcmj/image/upload/v1768580466/vihara-new-logo_csgllk.png"
             alt="Vihara" width="200"
             style="display:block;margin:0 auto;border:0;outline:none;text-decoration:none;">
      </td>
    </tr>

    <!-- Body -->
    <tr>
      <td style="padding:0 40px 30px 40px;">
        <p style="margin:0 0 15px 0;font-size:14px;color:#333;">Hi ${firstName},</p>

        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          Thank you for applying for the Video Editor (AI) role at Vihara.
        </p>

        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          The next step is a take-home assignment: <strong>a 15-second investor ad with an AI presenter</strong>.
          Vihara opens it, one of three live Vihara listings sits in the middle, and Vihara closes it.
          The full brief, with the three listings to choose from, is attached as a PDF.
        </p>

        <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#555;">
          In 15 seconds, can you make an investor stop, want this property, and remember Vihara?
          It should take about 5 to 6 focused hours. One great ad beats three average ones.
        </p>

        <div style="padding:20px;background-color:#f8f9fa;border-left:4px solid #0384fb;margin-bottom:20px;">
          <p style="margin:0 0 8px 0;font-size:14px;font-weight:bold;color:#333;">Deadline</p>
          <p style="margin:0;font-size:14px;line-height:1.6;color:#555;">
            Please send your work within <strong>48 hours</strong> of receiving this email.
            Submitting within 24 hours is a plus, but quality comes first.
          </p>
        </div>

        <p style="margin:0 0 8px 0;font-size:14px;font-weight:bold;color:#333;">What to make</p>
        <ol style="margin:0 0 20px 0;padding-left:20px;font-size:14px;line-height:1.6;color:#555;">
          <li>A one-page message brief.</li>
          <li>A hook pack: five hooks, and the one you picked and why.</li>
          <li>A timed 15-second script (30 to 40 spoken words).</li>
          <li>The video: 15 seconds, 9:16, AI presenter, captions and a Vihara end card.</li>
          <li>Two hook variants cut onto the same body.</li>
          <li>Brand and process notes: one style frame, plus the tools and models you used.</li>
        </ol>

        <p style="margin:0 0 8px 0;font-size:14px;font-weight:bold;color:#333;">How to submit</p>
        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          Put everything in one Google Drive folder named <strong>Firstname_Lastname_Vihara_VideoEditor</strong>,
          viewable by anyone with the link, with a three-minute walkthrough video (Loom or similar).
          Email the folder link to
          <a href="mailto:info@vihara.ai" style="color:#0384fb;text-decoration:none;">info@vihara.ai</a>
          with the subject line <strong>Video Editor Assignment — Your Name</strong>.
        </p>

        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          Please keep the brief private. Copy the listing numbers exactly, and never let AI change the house.
          Your work stays yours: we use it only to evaluate your application.
        </p>

        <p style="margin:0 0 25px 0;font-size:14px;line-height:1.6;color:#555;">
          If something is unclear, make a sensible assumption, write it down and keep going.
          Good luck. Show us how you think, and how you ship.
        </p>

        <p style="margin:0;font-size:14px;color:#666;">
          Best regards,<br><strong>Vihara Hiring Team</strong><br>
          <a href="https://www.vihara.ai" style="color:#0384fb;text-decoration:none;">www.vihara.ai</a>
        </p>
      </td>
    </tr>

    <!-- Footer -->
    <tr>
      <td style="padding:20px 40px;border-top:1px solid #e2e8f0;">
        <p style="margin:0;font-size:12px;color:#d1d5db;text-align:center;">
          © ${new Date().getFullYear()} Vihara · RL Auction Inc. · All rights reserved.<br>
          We respect your right to privacy. View our policy
          <a href="https://www.vihara.ai/privacy-statement" style="color:#d1d5db;text-decoration:underline;">here</a>.
        </p>
      </td>
    </tr>

  </table>
</body>
</html>`;
};

module.exports = careerVideoEditorAssignmentEmail;
