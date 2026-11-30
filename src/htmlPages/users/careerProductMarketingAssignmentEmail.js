// src/htmlPages/users/careerProductMarketingAssignmentEmail.js
// Sent to Product Marketing Manager applicants instead of the generic confirmation.
// The assignment PDF is attached by careerController (see PMM_ASSIGNMENT_PDF).
// Candidates submit by emailing a Drive folder link to info@vihara.ai, as the PDF asks.

/**
 * @param {string} firstName
 * @returns {string} HTML string
 */
const careerProductMarketingAssignmentEmail = (firstName) => {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>Vihara Product Marketing Manager - Your Assignment</title>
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
          Thank you for applying for the Product Marketing Manager role at Vihara.
        </p>

        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          The next step is a take-home assignment: <strong>launch "Buy-Box Match"</strong>,
          a feature our product team is about to ship. The full brief is attached as a PDF.
        </p>

        <p style="margin:0 0 20px 0;font-size:14px;line-height:1.6;color:#555;">
          We want to see how you turn a product feature into demand, end to end.
          It should take about 6 to 8 focused hours. Fewer things done well beats a long, generic plan.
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
          <li>A one-page launch brief.</li>
          <li>Three Meta ad concepts and one Google search ad.</li>
          <li>A three-email sequence, with Email 1 fully designed.</li>
          <li>A landing page hero plus one section below it.</li>
          <li>A Skills.md AI workflow, three outputs it produced, and an MCP/API automation plan.</li>
          <li>A product handoff: your questions and requests for the product team.</li>
        </ol>

        <p style="margin:0 0 8px 0;font-size:14px;font-weight:bold;color:#333;">How to submit</p>
        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          Put everything in one Google Drive folder named <strong>Firstname_Lastname_Vihara_PMM</strong>,
          viewable by anyone with the link, with a five-minute walkthrough video (Loom or similar).
          Email the folder link to
          <a href="mailto:info@vihara.ai" style="color:#0384fb;text-decoration:none;">info@vihara.ai</a>
          with the subject line <strong>PMM Assignment — Your Name</strong>.
        </p>

        <p style="margin:0 0 15px 0;font-size:14px;line-height:1.6;color:#555;">
          Please keep the brief private. Don't contact real investors, run live ads or send real emails.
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

module.exports = careerProductMarketingAssignmentEmail;
