"use strict";
/**
 * Claude Code skips a guard after 10 seconds. Better to stop earlier and say so.
 * A guard is one process for one call, so its clock runs over everything it does.
 */
const { tooLong } = require("./io");

const MAX_MS = 4000;
let deadline = null;
const startClock = () => (deadline = Date.now() + MAX_MS);
function checkClock() {
  if (deadline !== null && Date.now() > deadline) throw tooLong();
}

module.exports = { MAX_MS, startClock, checkClock };
