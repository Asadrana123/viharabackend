// An editor with admin dashboard access (user.adminAccess, switched in Studio > Editors) passes the admin
// gate but stays an editor everywhere else; who is an admin or an editor stays with real admins.
const test = require("node:test");
const assert = require("node:assert/strict");
const { authorizeRoles, onlyRealAdmins } = require("./auth");
const { hasAdminPanel, isRealAdmin } = require("../utils/adminAccess");

const admin = { role: "admin" };
const editorWithAccess = { role: "editor", adminAccess: true };
const editor = { role: "editor", adminAccess: false };
const editorNoField = { role: "editor" };
const userWithStrayFlag = { role: "user", adminAccess: true };
const seller = { role: "seller" };

const run = (mw, user) => {
  let passed = null;
  mw({ user }, {}, (err) => { passed = err ? err.statuscode : true; });
  return passed;
};

test("hasAdminPanel: admins, and editors with the switch on", () => {
  assert.equal(hasAdminPanel(admin), true);
  assert.equal(hasAdminPanel(editorWithAccess), true);
  assert.equal(hasAdminPanel(editor), false);
  assert.equal(hasAdminPanel(editorNoField), false);
  assert.equal(hasAdminPanel(userWithStrayFlag), false, "the switch only counts for an editor");
  assert.equal(hasAdminPanel(seller), false);
  assert.equal(hasAdminPanel(undefined), false);
});

test("isRealAdmin: only the admin role", () => {
  assert.equal(isRealAdmin(admin), true);
  assert.equal(isRealAdmin(editorWithAccess), false);
});

test("authorizeRoles('admin') lets an editor with access in, and no other editor", () => {
  const gate = authorizeRoles("admin");
  assert.equal(run(gate, admin), true);
  assert.equal(run(gate, editorWithAccess), true);
  assert.equal(run(gate, editor), 403);
  assert.equal(run(gate, userWithStrayFlag), 403);
  assert.equal(run(gate, seller), 403);
  assert.equal(run(gate, undefined), 401);
});

test("authorizeRoles without 'admin' is unchanged by the switch", () => {
  const sellersOnly = authorizeRoles("seller");
  assert.equal(run(sellersOnly, editorWithAccess), 403);
  assert.equal(run(sellersOnly, seller), true);
  const studio = authorizeRoles("editor", "admin");
  assert.equal(run(studio, editor), true);
  assert.equal(run(studio, editorWithAccess), true);
});

test("onlyRealAdmins refuses an editor with access", () => {
  assert.equal(run(onlyRealAdmins, admin), true);
  assert.equal(run(onlyRealAdmins, editorWithAccess), 403);
  assert.equal(run(onlyRealAdmins, editor), 403);
  assert.equal(run(onlyRealAdmins, undefined), 401);
});

// Which guard a route declares, read from the route file's text. Loading the route files would open
// queue and database connections that keep the test process alive.
const fs = require("node:fs");
const path = require("node:path");
const routeSource = (file) => fs.readFileSync(path.join(__dirname, "..", "routes", file), "utf8");
const declared = (src, method, route) => {
  const esc = route.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const m = src.match(new RegExp(`router\\.${method}\\(\\s*["']${esc}["'],([^;]*?)\\);`, "s"));
  assert.ok(m, `${method.toUpperCase()} ${route} exists`);
  return m[1];
};

test("creating admins, changing roles and deleting users are for real admins only", () => {
  const src = routeSource("users/adminRoutes.js");
  for (const [method, route] of [["post", "/register-admin"], ["put", "/user/:id/role"], ["delete", "/user/:id"]]) {
    const guard = declared(src, method, route);
    assert.match(guard, /onlyRealAdmins/, `${method.toUpperCase()} ${route}`);
    assert.doesNotMatch(guard, /authorizeRoles/, `${method.toUpperCase()} ${route}`);
  }
  // The rest of the dashboard's user routes stay open to an editor with access.
  assert.match(declared(src, "get", "/users"), /authorizeRoles\("admin"\)/);
});

test("the Studio's admin pages stay with real admins, so the Studio is unchanged for editors", () => {
  const src = routeSource("studio/studioRoutes.js");
  for (const [method, route] of [
    ["get", "/editors"], ["post", "/editors"], ["delete", "/editors/:userId"], ["put", "/editors/:userId/admin-access"],
    ["post", "/editors/:userId/import"], ["put", "/questions"], ["post", "/problems/:id/resolve"],
  ]) {
    assert.match(declared(src, method, route), /onlyRealAdmins/, `${method.toUpperCase()} ${route}`);
  }
  assert.doesNotMatch(src, /authorizeRoles\("admin"\)/, "no Studio route uses the widened admin gate");
});
