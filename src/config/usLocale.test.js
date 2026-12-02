const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { DateTime, Settings } = require("luxon");

// Dates, times and numbers are written in US English whatever the machine's language (config/usLocale.js).

test("Luxon writes US English after usLocale loads, even on a machine set to English (India)", () => {
  const before = Settings.defaultLocale;
  try {
    Settings.defaultLocale = "en-IN";
    require("./usLocale").useUsLocale();
    const t = DateTime.fromISO("2026-12-02T15:00:00", { zone: "America/Los_Angeles" });
    assert.equal(`${t.toFormat("h:mm a")} ${t.offsetNameShort}`, "3:00 PM PST");
  } finally {
    Settings.defaultLocale = before;
  }
});

test("the app and the server load usLocale before anything formats", () => {
  for (const f of ["../app.js", "../index.js"]) {
    const src = fs.readFileSync(path.join(__dirname, f), "utf8");
    assert.match(src, /require\(['"]\.\/config\/usLocale['"]\)/, `${f} does not load config/usLocale`);
  }
});

test("every built-in date and number format names its language (en-US)", () => {
  const root = path.join(__dirname, "..");
  const bare = /toLocale(Date|Time)?String\(\s*\)|Intl\.(DateTimeFormat|NumberFormat|RelativeTimeFormat)\(\s*(\)|undefined|\{)/;
  const found = [];
  const walk = (dir) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name !== "node_modules") walk(p);
      } else if (e.name.endsWith(".js") && !e.name.endsWith(".test.js")) {
        fs.readFileSync(p, "utf8")
          .split("\n")
          .forEach((line, i) => {
            if (bare.test(line)) found.push(`${path.relative(root, p)}:${i + 1}`);
          });
      }
    }
  };
  walk(root);
  assert.deepEqual(found, [], `Give these a language, e.g. toLocaleString("en-US"): ${found.join(", ")}`);
});
