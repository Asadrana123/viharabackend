// The /deal funnel tracking helpers (Prajwal, 4 Dec 2026). node --test
const test = require("node:test");
const assert = require("node:assert");
const { cleanMeta } = require("./leadEvents");
const { isTestSignup } = require("./testLeads");
const { applyUrl, applyShort, pdfUrl } = require("../../config/dealSheet");
const PropertyFinancing = require("../../model/property/propertyFinancingModel");
const { applyLinkFor } = require("../property/financingService");

test("event meta never keeps an email, phone or name", () => {
  assert.deepStrictEqual(cleanMeta({ email: "a@b.c", phoneNormalized: "+1", firstName: "A", mobilePhone: "1", src: "email", messageId: "<x>", empty: "" }), { src: "email", messageId: "<x>" });
  assert.strictEqual(cleanMeta({ email: "x" }), null);
});

test("team test sign-ups", () => {
  assert.ok(isTestSignup({ email: "Someone@Vihara.ai" }));
  assert.ok(isTestSignup({ email: "jo+test1@gmail.com" }));
  assert.ok(!isTestSignup({ email: "buyer@gmail.com", phoneNormalized: "+13105550100" }));
  process.env.TEST_LEAD_PHONES = "+13105550100, +13105550101";
  assert.ok(isTestSignup({ email: "buyer@gmail.com", phoneNormalized: "+13105550101" }));
  delete process.env.TEST_LEAD_PHONES;
});

test("our apply and PDF links carry the source and never personal data", () => {
  assert.match(applyUrl("VH-8F2K", "email"), /\/apply\/VH-8F2K\?src=email$/);
  assert.match(applyShort("VH-8F2K"), /^[^/:]+\/apply\/VH-8F2K$/);
  assert.match(pdfUrl("tok", "sheet"), /\/s\/tok\/pdf\?src=sheet$/);
});

test("applyLinkFor: the lead's loan link, else the first offered loan with a link, else none", async (t) => {
  const record = {
    loans: [
      { loanType: "fha", enabled: true, applicationUrl: "" },
      { loanType: "residential", enabled: true, applicationUrl: "https://lender.example/apply" },
    ],
  };
  t.mock.method(PropertyFinancing, "findOne", () => ({ select: () => ({ lean: async () => record }) }));
  const product = { _id: "p1", financing: { enabled: true, loans: [{ loanType: "fha" }, { loanType: "residential" }] } };

  assert.deepStrictEqual(await applyLinkFor({ needsFinancing: "yes", loanType: "residential" }, product), { url: "https://lender.example/apply", loanType: "residential" });
  // No loan question asked: the first enabled loan with a link.
  assert.deepStrictEqual(await applyLinkFor({ needsFinancing: "yes", loanType: "" }, product), { url: "https://lender.example/apply", loanType: "residential" });
  // Their loan has no link: nothing (never another loan's lender).
  assert.strictEqual((await applyLinkFor({ needsFinancing: "yes", loanType: "fha" }, product)).url, "");
  // Cash, or financing off for the property.
  assert.strictEqual((await applyLinkFor({ needsFinancing: "no" }, product)).url, "");
  assert.strictEqual((await applyLinkFor({ needsFinancing: "yes" }, { ...product, financing: { enabled: false } })).url, "");
});

test("the /deal sign-up text is never sent to a team test lead", async () => {
  const { sendSheetNotice } = require("../dealSheet/phoneCodeService");
  for (const lead of [{ _id: undefined, isTest: true }, { email: "qa@vihara.ai" }, { email: "me+test@example.com" }]) {
    const r = await sendSheetNotice({ fullName: "Test Buyer", ...lead }, { phone: "+17019236106", street: "960 Larrabee St" });
    assert.deepStrictEqual(r, { ok: false, reason: "test" });
  }
});
