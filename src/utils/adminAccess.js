// Who may use the admin dashboard.
//
// An admin, or a Studio editor whose `adminAccess` switch an admin turned on (Studio > Editors).
// Such an editor keeps the editor role, so the Studio treats them exactly as before (their own
// videos, their own choices); only the admin dashboard opens to them.
//
// Some things stay with real admins only (`isRealAdmin`): who is an admin or an editor (creating
// admins, changing roles, deleting users, the Studio's Editors and Questions pages, this switch).
// Studio code keeps checking `role === "admin"` on purpose: editor behaviour there is unchanged.

const isRealAdmin = (user) => user?.role === "admin";

const hasAdminPanel = (user) => isRealAdmin(user) || (user?.role === "editor" && user?.adminAccess === true);

module.exports = { isRealAdmin, hasAdminPanel };
