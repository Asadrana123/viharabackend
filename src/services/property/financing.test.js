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
