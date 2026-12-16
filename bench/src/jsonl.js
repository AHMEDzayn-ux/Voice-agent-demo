"use strict";

const fs = require("fs");

function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function appendJsonLines(file, rows) {
  if (rows.length) fs.appendFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

module.exports = { readJsonLines, appendJsonLines };
