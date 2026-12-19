// Late-bound actions. A module that sits above its callers registers its action here with `Object.assign(ui, { ... })`,
// and a lower module calls `ui.name()` instead of importing upward, so the import graph stays acyclic (test/ui/import-cycles.test.ts).
// Every entry is assigned once, at load time, by the module named in the comment.
export const ui = {
  // select(id): select.js
  // refreshTabs(), switchTo(id): tabs.js
  // openConnections(): connections.js
  // askDirty(id, text, canCommit): sidebar.js
  // schedulePanels(): panels/body.js
};
