// Per-property financing: what the admin may save, what buyers may see, and the change history.
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { cleanLoans, diffFinancing, publicFinancing, cleanPartner } = require("./financingService");
const Product = require("../../model/property/productModel");

const FAY = { _id: "64b000000000000000000001", name: "Fay Financing", active: true };
const OLD = { _id: "64b000000000000000000002", name: "Old Lender", active: false };
const partners = [FAY, OLD];
const dscr = { loanType: "dscr", enabled: true, partnerId: FAY._id, minDownPct: "20", rateRange: "7.5-8.5%", maxLtv: 80, internalNote: "approved 2 Dec" };
const row = (loans, type) => loans.find((l) => l.loanType === type);

test("a new property is cash only", () => {
  assert.equal(new Product({}).financing.enabled, false);
});

test("a loan type needs a listed, active partner that hasn't declined", () => {
  assert.equal(row(cleanLoans([dscr], [], partners), "dscr").minDownPct, 20);
  assert.throws(() => cleanLoans([{ ...dscr, partnerId: null }], [], partners), /choose a partner/);
  assert.throws(() => cleanLoans([{ ...dscr, partnerId: "64b0000000000000000000ff" }], [], partners), /Partners list/);
  assert.throws(() => cleanLoans([{ ...dscr, partnerId: OLD._id }], [], partners), /inactive/);
  assert.throws(() => cleanLoans([{ ...dscr, partnerStatus: "declined" }], [], partners), /declined/);
  assert.equal(row(cleanLoans([{ ...dscr, enabled: false, partnerStatus: "declined" }], [], partners), "dscr").partnerStatus, "declined");
  assert.throws(() => cleanLoans([{ ...dscr, minDownPct: 120 }], [], partners), /between 0 and 100/);
});

test("Other needs a name, and buyers never get a partner's name through it", () => {
  const other = { loanType: "other", enabled: true, partnerId: FAY._id };
  assert.throws(() => cleanLoans([other], [], partners), /give the loan a name/);
  assert.throws(() => cleanLoans([{ ...other, otherName: "fay financing bridge" }], [], partners), /partner's name/);
});

test("rows that weren't sent keep their saved values", () => {
  const saved = cleanLoans([dscr], [], partners);
  assert.deepEqual(row(cleanLoans(undefined, saved, partners), "dscr"), row(saved, "dscr"));
});

test("buyers get the loan name and minimum down only, and nothing when it's off", () => {
  const loans = cleanLoans([dscr], [], partners);
  assert.deepEqual(publicFinancing(true, loans), { enabled: true, loans: [{ loanType: "dscr", name: "Rental loan (DSCR)", nameEs: "", minDownPct: 20 }] });
  assert.deepEqual(publicFinancing(false, loans), { enabled: false, loans: [] });
});

test("the history says what changed in plain words", () => {
  const nameOf = (id) => partners.find((p) => p._id === id)?.name || "";
  const before = { enabled: false, financeability: "unknown", loans: [] };
  const after = { enabled: true, financeability: "unknown", loans: cleanLoans([{ ...dscr, partnerStatus: "approved" }], [], partners) };
  const texts = diffFinancing(before, after, nameOf).map((c) => c.text);
  assert.ok(texts.includes("turned financing on"));
  assert.ok(texts.includes("turned on Rental loan (DSCR), partner Fay Financing"));
  assert.ok(texts.includes("changed Rental loan (DSCR) partner status: Pending review → Approved"));
  assert.deepEqual(diffFinancing(after, after, nameOf), []);
});

test("partners need a name, a type and real state codes", () => {
  assert.deepEqual(cleanPartner({ name: "Fay", type: "private_lender", states: ["tx", "TX"] }).states, ["TX"]);
  assert.throws(() => cleanPartner({ type: "bank" }), /name is required/);
  assert.throws(() => cleanPartner({ name: "Fay", type: "bank", states: ["Texas"] }), /state code/);
});

const { getPropertyDisclaimers } = require("../../config/property/termsAndConditions");
const { buildPropertyVoicePrompt } = require("../calling/propertyVoicePromptBuilder");
const { scorePair } = require("../buyerMatch/scoring");
const OFF = { street: "1 Test St", city: "San Francisco", state: "CA", financing: { enabled: false, loans: [] } };
const ON = { ...OFF, financing: { enabled: true, loans: [{ loanType: "residential", name: "Home loan" }] } };

test("the terms' payment line follows the Financing tab", () => {
  const line = (p) => getPropertyDisclaimers(p).bulletDisclaimers[1];
  assert.match(line(OFF), /payment in cash within 30 days/);
  assert.match(line(ON), /payment, either in cash or through financing, within 30 days/);
  assert.match(line({ ...OFF, financing: undefined }), /payment in cash within 30 days/);
});

test("Maya offers only this home's loan types, and none on a cash-only home", () => {
  const script = (p) => buildPropertyVoicePrompt(p).systemPrompt;
  assert.match(script(OFF), /CASH ONLY/);
  assert.doesNotMatch(script(OFF), /financing options|takes financing/);
  assert.match(script(ON), /The only financing offered on it: a regular home loan\./);
  assert.doesNotMatch(script(ON), /CASH ONLY|D S C R/);
});

test("a /find financing buyer is only matched to homes with financing on, or ones they picked", () => {
  const lead = { financingOnly: true, locations: [], registeredSlugs: ["picked"] };
  assert.equal(scorePair(lead, { slug: "cash", hasFinancing: false }), null);
  for (const prop of [{ slug: "fin", hasFinancing: true }, { slug: "picked", hasFinancing: false }]) {
    assert.notEqual(scorePair({ ...lead, budget: { min: null, max: 500000 }, engagement: {} }, { price: 300000, regions: [], ...prop }), null);
  }
});

test("an application link must be https, and buyers only learn that there is one", () => {
  const link = "https://simplenexus.com/homehub/signup/TONY@USMTG.COM";
  const saved = cleanLoans([{ ...dscr, applicationUrl: link }], [], partners);
  assert.equal(row(saved, "dscr").applicationUrl, link);
  assert.throws(() => cleanLoans([{ ...dscr, applicationUrl: "http://example.com" }], [], partners), /https/);
  assert.throws(() => cleanLoans([{ ...dscr, applicationUrl: "not a link" }], [], partners), /web address/);
  // Left out of the request: the saved link stays.
  assert.equal(row(cleanLoans([{ ...dscr }], saved, partners), "dscr").applicationUrl, link);
  const offer = publicFinancing(true, saved);
  assert.equal(offer.loans[0].apply, true);
  assert.ok(!JSON.stringify(offer).includes("simplenexus"));
  assert.equal(publicFinancing(true, cleanLoans([dscr], [], partners)).loans[0].apply, undefined);
});

test("the terms get a Financing section only when financing is on", () => {
  const on = getPropertyDisclaimers({ state: "CA", financing: { enabled: true, loans: [{ loanType: "residential", name: "Home loan" }] } });
  const off = getPropertyDisclaimers({ state: "CA" });
  const fin = on.legalSections.find((s) => s.heading === "Financing");
  assert.ok(fin && /^You're leaving Vihara/.test(fin.paragraphs[0]) && /not guaranteed/.test(fin.paragraphs[0]));
  assert.ok(!off.legalSections.some((s) => s.heading === "Financing"));
});

test("the disclaimer's bold lead is the text up to the first colon", () => {
  const { splitLead } = require("./financingDisclaimer");
  assert.deepEqual(splitLead("Before you continue: you're leaving."), { lead: "Before you continue:", rest: "you're leaving." });
  assert.deepEqual(splitLead("Antes de continuar: estás saliendo."), { lead: "Antes de continuar:", rest: "estás saliendo." });
  assert.deepEqual(splitLead("No lead here. Rates: none."), { lead: "", rest: "No lead here. Rates: none." });
});
