// People besides Maya and Ollie in a Studio video (Preetham, 2026-12-05): make character sheets, choose one, upload
// one, tick who is in the video. What the Creative OS sends is trimmed, and each click is checked before it is queued.
const test = require("node:test");
const assert = require("node:assert/strict");
const { cleanUpdate, cleanSlot, castMakeCommand, castChooseCommand, castPickCommand, cleanCastUpload } = require("./runService");

const cast = {
  usdEach: 0.05,
  maxSheets: 4,
  maxPeople: 4,
  canPick: true,
  canMake: true,
  picked: ["raj"],
  inPlan: [],
  people: [
    { id: "raj", name: "Raj", idea: "A first-time buyer in his 30s", origin: "studio", state: "pending", by: "Preetham", sheetSlot: null, options: [{ file: "assets/characters/raj/references/raj-sheet-v1.png", slot: "cast-raj-o1" }] },
    { id: "lena", name: "Lena", idea: "A neighbour", origin: "upload", state: "approved", by: "Dinesh", sheetSlot: "cast-lena", options: [] },
  ],
};
const run = (over = {}) => ({ runId: "1793500000.000001", state: "hook-choice", spent: 1, cast, ...over });

test("the People panel is kept from the server's update, trimmed", () => {
  const u = cleanUpdate({ runId: "1793500000.000001", state: "hook-choice", cast: { ...cast, people: [...cast.people, { id: "Bad Id", name: "x" }], secret: "x" } });
  assert.equal(u.fields.cast.people.length, 2);
  assert.equal(u.fields.cast.people[0].options[0].slot, "cast-raj-o1");
  assert.equal(u.fields.cast.secret, undefined);
  assert.deepEqual(u.fields.cast.picked, ["raj"]);
  assert.equal(cleanSlot("cast-raj-o1"), "cast-raj-o1");
  assert.equal(cleanSlot("cast-lena"), "cast-lena");
});

test("Make: a new person needs a name and a description; 1 to 4 sheets within the video's limit", () => {
  const ok = castMakeCommand(run(), { name: "Sam", idea: "Late 20s, tall, grey hoodie, relaxed", count: 3 });
  assert.deepEqual(ok.command, { type: "cast-make", data: { name: "Sam", idea: "Late 20s, tall, grey hoodie, relaxed", count: 3 } });
  assert.throws(() => castMakeCommand(run(), { name: "", idea: "Late 20s, tall", count: 3 }), /short name/);
  assert.throws(() => castMakeCommand(run(), { name: "Sam", idea: "tall", count: 3 }), /Describe the person/);
  assert.throws(() => castMakeCommand(run(), { name: "Sam", idea: "Late 20s, tall, grey hoodie", count: 5 }), /1 to 4/);
  assert.throws(() => castMakeCommand(run({ spent: 14.9 }), { name: "Sam", idea: "Late 20s, tall, grey hoodie", count: 3 }), /limit/);
  assert.throws(() => castMakeCommand(run({ state: "approved" }), { name: "Sam", idea: "Late 20s, tall, grey hoodie", count: 1 }), /already approved/);
});

test("Make more: a saved person not chosen yet, with an optional change", () => {
  assert.deepEqual(castMakeCommand(run({ state: "gate-a" }), { id: "raj", count: 2, change: "older" }).command, { type: "cast-make", data: { id: "raj", count: 2, change: "older" } });
  assert.throws(() => castMakeCommand(run(), { id: "lena", count: 2 }), /already has a chosen sheet/);
  assert.throws(() => castMakeCommand(run(), { id: "nobody", count: 2 }), /not saved/);
});

test("a person the plan names with no record (LH960-V09) is described and uploaded for under the plan's id", () => {
  const planned = run({ state: "gate-a", cast: { ...cast, inPlan: ["neighbour-two"], people: [...cast.people, { id: "neighbour-two", name: "neighbour-two", idea: "", origin: "brief", state: "no-brief", by: "", sheetSlot: null, options: [] }] } });
  assert.deepEqual(castMakeCommand(planned, { id: "neighbour-two", name: "Bo", idea: "A neighbour in his 70s, flat cap", count: 2 }).command, { type: "cast-make", data: { id: "neighbour-two", name: "Bo", idea: "A neighbour in his 70s, flat cap", count: 2 } });
  assert.throws(() => castMakeCommand(planned, { id: "neighbour-two", count: 2 }), /short name/);
  const file = { buffer: Buffer.from("png"), size: 3, mimetype: "image/png" };
  assert.equal(cleanCastUpload(planned, { id: "neighbour-two", name: "Bo", idea: "A neighbour", fictional: "true" }, file).id, "neighbour-two");
  assert.throws(() => cleanCastUpload(planned, { id: "lena", name: "Lena", idea: "A neighbour", fictional: "true" }, file), /already has a chosen sheet/);
  assert.throws(() => cleanCastUpload(planned, { id: "nobody", name: "X", idea: "A neighbour", fictional: "true" }, file), /not saved/);
});

test("Choose: only a sheet waiting for a choice", () => {
  const file = "assets/characters/raj/references/raj-sheet-v1.png";
  assert.deepEqual(castChooseCommand(run(), { id: "raj", file }).command, { type: "cast-choose", data: { id: "raj", file } });
  assert.throws(() => castChooseCommand(run(), { id: "raj", file: "other.png" }), /not waiting/);
});

test("Pick: saved people only, at most 4, before the plan is written", () => {
  assert.deepEqual(castPickCommand(run(), { ids: ["raj", "lena", "raj"] }).command, { type: "cast-pick", data: { ids: ["raj", "lena"] } });
  assert.deepEqual(castPickCommand(run(), { ids: [] }).command.data.ids, []);
  assert.throws(() => castPickCommand(run(), { ids: ["nobody"] }), /not saved/);
  assert.throws(() => castPickCommand(run({ state: "gate-a" }), { ids: ["raj"] }), /already written/);
});

test("Upload: a picture, a name, a few words and the made-up-person box", () => {
  const file = { buffer: Buffer.from("png"), size: 3, mimetype: "image/png" };
  const u = cleanCastUpload(run(), { name: "Lena", idea: "A neighbour", fictional: "true" }, file);
  assert.match(u.key, /^uploads\/1793500000\.000001\/cast-[0-9a-f]{64}\.png$/);
  assert.equal(u.fileName, "sheet.png");
  assert.throws(() => cleanCastUpload(run(), { name: "Lena", idea: "A neighbour" }, file), /made-up person/);
  assert.throws(() => cleanCastUpload(run(), { name: "Lena", idea: "A neighbour", fictional: "true" }, { ...file, mimetype: "image/gif" }), /JPEG, PNG or WebP/);
  assert.throws(() => cleanCastUpload(run({ state: "done" }), { name: "Lena", idea: "A neighbour", fictional: "true" }, file), /finished/);
});
