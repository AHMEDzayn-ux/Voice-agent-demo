"use strict";

const fs = require("fs");
const readline = require("readline");

function readJsonLines(file) {
  if (!fs.existsSync(file)) return [];
  return fs.readFileSync(file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

function appendJsonLines(file, rows) {
  if (rows.length) fs.appendFileSync(file, rows.map((row) => JSON.stringify(row)).join("\n") + "\n");
}

// Keeps only the rows that pass, reading one line at a time: raw.jsonl of a full run is too big to load
// at once on a small server.
async function filterJsonLines(file, keep) {
  if (!fs.existsSync(file)) return;
  const temporary = `${file}.tmp`;
  const output = fs.createWriteStream(temporary);
  const lines = readline.createInterface({ input: fs.createReadStream(file), crlfDelay: Infinity });
  for await (const line of lines) {
    if (line && keep(JSON.parse(line)) && !output.write(`${line}\n`)) await new Promise((resolve) => output.once("drain", resolve));
  }
  await new Promise((resolve, reject) => output.end((error) => (error ? reject(error) : resolve())));
  fs.renameSync(temporary, file);
}

module.exports = { readJsonLines, appendJsonLines, filterJsonLines };
