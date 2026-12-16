"use strict";

(() => {
  // Each group may define a transcript, expected intent, and expected fields.
  const fixtures = { groups: {}, recordings: [] };
  if (typeof module === "object" && module.exports) module.exports = fixtures;
  else window.RecordedScenarios = fixtures;
})();
