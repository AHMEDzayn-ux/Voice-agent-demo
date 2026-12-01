"use strict";

const { readDictatedDigits } = require("./dictated-digits.js");

const validNic = /^(?:\d{9}[VX]|\d{12})$/;
const nicLabel = /\bNIC\b|එන්\s*අයි\s*සී/giu;
const uncertainNicLabel = /මගේ\s+(?:එස|එස්)\s+නම්බ(?:්|ර්)?\s+එක/giu;
const nextField = /\b(?:phone|email|e-mail|account|delivery)\b|දුරකථන|ඊමේල්|ඉමේල්/iu;
const correction = /\b(?:sorry|actually|i mean|no)\b|නෑ|නැහැ|සොරි/giu;
const suffixCue = /\b(?:ending|end|last|suffix)\b|අන්තිම|අවසාන/iu;
const hundredWords = { 100: "එකසිය", 200: "දෙසිය", 300: "තුන්සිය", 400: "හාරසිය", 500: "පන්සිය", 600: "හයසිය", 700: "හත්සිය", 800: "අටසිය", 900: "නවසිය" };

function parseGroups(text) {
  const trimmed = text.trim().toLowerCase();
  const letter = trimmed.match(/(?:^|[\s\d-])(v|x|වී|එක්ස්)$/u)?.[1];
  const digits = letter ? trimmed.slice(0, -letter.length).trim() : trimmed;
  const normalized = digits.replace(/\b([2-9]0)\s+(එක|දෙක|තුන|හතර|පහ|හය|හත|අට|නවය)යි/gu,
    (match, tens, unit) => `${Number(tens) + Number(readDictatedDigits(unit))}`)
    .replace(/\b([1-9]00)\s+(?=(?:විසි|තිස්|හතළිස්|හතලිස්|පනස්|හැට|හැත්තෑ|අසූ|අනූ)\s)/gu,
      (match, hundreds) => `${hundredWords[hundreds]} `);
  const value = readDictatedDigits(normalized);
  if (!value) return null;
  return value + (letter ? /^(?:v|වී)$/u.test(letter) ? "V" : "X" : "");
}

function candidates(text) {
  const groups = text.match(/\d+|[\p{L}\p{M}]+/gu) || [];
  const values = new Set();
  for (let end = 1; end <= groups.length; end++) {
    for (let start = Math.max(0, end - 22); start < end; start++) {
      const value = parseGroups(groups.slice(start, end).join(" "));
      if (value) values.add(value);
    }
  }
  return values;
}

function nicSection(text, allowUncertainLabel) {
  const matches = [...text.matchAll(nicLabel)];
  if (matches.length > 1) return null;
  const marker = matches[0] || (allowUncertainLabel ? [...text.matchAll(uncertainNicLabel)][0] : null);
  if (!marker) return null;
  const start = marker.index + marker[0].length;
  const section = text.slice(start, start + 320).split(nextField)[0];
  if (matches.length) return section;
  const cue = [...section.matchAll(correction)][0];
  if (!cue || !suffixCue.test(section.slice(cue.index))) return null;
  return legacyLetter([...candidates(section.slice(0, cue.index))]) ? section : null;
}

function uniqueSuffix(updates) {
  const suffixes = updates.filter((value) => /^\d{2,8}[VX]?$/.test(value)).sort((a, b) => b.length - a.length);
  return !suffixes.length || suffixes[0].length === suffixes[1]?.length ? null : suffixes[0];
}

function legacyLetter(originals) {
  const candidatesWithLetter = originals.filter((value) => /^\d{4,9}[VX]$/.test(value));
  const letters = new Set(candidatesWithLetter.map((value) => value.at(-1)));
  return letters.size === 1 ? [...letters][0] : "";
}

function resolveSpokenNic(text, modelValue = null, allowUncertainLabel = false) {
  const section = nicSection(text, allowUncertainLabel);
  if (!section) return modelValue;
  const cues = [...section.matchAll(correction)];
  const beforeCorrection = [...candidates(section.slice(0, cues[0]?.index))];
  const originals = beforeCorrection.filter((value) => validNic.test(value));
  if (!cues.length) return originals.length === 1 ? originals[0] : modelValue;

  const fallback = originals.includes(modelValue) ? null : modelValue;
  const amended = section.slice(cues.at(-1).index + cues.at(-1)[0].length);
  const updates = [...candidates(amended)];
  const full = updates.filter((value) => validNic.test(value));
  if (full.length === 1) return full[0];
  if (full.length || !suffixCue.test(amended)) return fallback;
  const statedSuffix = uniqueSuffix(updates);
  if (!statedSuffix) return fallback;
  // A recognized partial legacy NIC cannot be upgraded to a 12-digit ID by joining it to its correction.
  if (originals.length !== 1) return legacyLetter(beforeCorrection) ? null : fallback;
  const original = originals[0];
  const suffix = /[VX]$/.test(original) && /^\d+$/.test(statedSuffix) ? statedSuffix + original.at(-1) : statedSuffix;
  const result = original.slice(0, -suffix.length) + suffix;
  return validNic.test(result) ? result : fallback;
}

function spokenNicSuffix(text, allowUncertainLabel = false) {
  const section = nicSection(text, allowUncertainLabel);
  if (!section) return null;
  const cue = [...section.matchAll(correction)].at(-1);
  if (!cue) return null;
  const amended = section.slice(cue.index + cue[0].length);
  if (!suffixCue.test(amended)) return null;
  const values = [...candidates(amended)];
  if (values.some((value) => validNic.test(value))) return null;
  const suffix = uniqueSuffix(values);
  if (!suffix || /[VX]$/.test(suffix)) return suffix;
  const firstCue = [...section.matchAll(correction)][0];
  const letter = legacyLetter([...candidates(section.slice(0, firstCue.index))]);
  return suffix + letter;
}

function inferLegacyNic(text, allowUncertainLabel = false) {
  const section = nicSection(text, allowUncertainLabel);
  if (!section) return null;
  const cue = [...section.matchAll(correction)][0];
  if (!cue) return null;
  const originals = [...candidates(section.slice(0, cue.index))];
  if (originals.some((value) => validNic.test(value))) return null;
  const partials = originals.filter((value) => /^\d{8}[VX]$/.test(value));
  if (partials.length !== 1) return null;
  const partial = partials[0];
  const suffix = spokenNicSuffix(text, allowUncertainLabel);
  // A four-digit ending leaves five leading digits. Require one observed digit to overlap the correction.
  if (!/^\d{4}[VX]$/.test(suffix ?? "") || partial[5] !== suffix[0] || partial.at(-1) !== suffix.at(-1)) return null;
  return partial.slice(0, 5) + suffix;
}

module.exports = { resolveSpokenNic, spokenNicSuffix, inferLegacyNic, validNic };
