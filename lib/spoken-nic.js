"use strict";

const { readDictatedDigits } = require("./dictated-digits.js");

const validNic = /^(?:\d{9}[VX]|\d{12})$/;
const nicLabel = /\bNIC\b|එන්\s*අයි\s*සී/giu;
const uncertainNicLabel = /මගේ\s+(?:එස|එස්)\s+නම්බ(?:්|ර්)?\s+එක/giu;
const nextField = /\b(?:phone|email|e-mail|account|delivery)\b|දුරකථන|ඊමේල්|ඉමේල්/iu;
const correction = /\b(?:sorry|actually|i mean|no)\b|නෑ|නැහැ|සොරි/giu;
const suffixCue = /\b(?:ending|end|last|suffix)\b|අන්තිම|අවසාන/iu;
const endingMarker = /\b(?:ends?\s+(?:in|with)|ending|suffix|last\s+(?:(?<count>\d+|one|two|three|four|five|six|seven|eight|nine)\s+)?(?:digits?|part))\b|අන්තිමට|අන්තිම\s+ඉලක්කම්|අවසානයට|අගට|கடைசியில்|கடைசி\s+இலக்கங்கள்/giu;
const hundredWords = { 100: "එකසිය", 200: "දෙසිය", 300: "තුන්සිය", 400: "හාරසිය", 500: "පන්සිය", 600: "හයසිය", 700: "හත්සිය", 800: "අටසිය", 900: "නවසිය" };

function parseGroups(text) {
  const trimmed = text.trim().toLowerCase();
  const letter = trimmed.match(/((?<![a-z])[vx]|වී|වි|එක්ස්|வீ|எக்ஸ்)$/u)?.[1];
  const digits = letter ? trimmed.slice(0, -letter.length).trim() : trimmed;
  const normalized = digits.replace(/\b([2-9]0)\s+(එක|දෙක|තුන|හතර|පහ|හය|හත|අට|නවය)යි/gu,
    (match, tens, unit) => `${Number(tens) + Number(readDictatedDigits(unit))}`)
    .replace(/\b([1-9]00)\s+(?=(?:විසි|තිස්|හතළිස්|හතලිස්|පනස්|හැට|හැත්තෑ|අසූ|අනූ)\s)/gu,
      (match, hundreds) => `${hundredWords[hundreds]} `);
  const value = readDictatedDigits(normalized);
  if (!value) return null;
  return value + (letter ? /^(?:v|වී|වි|வீ)$/u.test(letter) ? "V" : "X" : "");
}

function numberRuns(text) {
  const words = text.match(/\d+|[\p{L}\p{M}]+/gu) || [];
  const values = [];
  for (let start = 0; start < words.length; start++) {
    let run;
    for (let end = start + 1; end <= Math.min(start + 22, words.length); end++) {
      const value = parseGroups(words.slice(start, end).join(" "));
      if (value) run = { value, end };
    }
    if (run) {
      values.push(run.value);
      start = run.end - 1;
    }
  }
  return [...new Set(values)];
}

function applyNicEnding(original, ending) {
  if (!validNic.test(original ?? "")) return null;
  const replacement = /[VX]$/.test(original) && /^\d+$/.test(ending) ? ending + original.at(-1) : ending;
  const amended = original.slice(0, -replacement.length) + replacement;
  return validNic.test(amended) ? amended : null;
}

function expectedNicReply(text, previous, knownEnding) {
  const section = (nicSection(text, true) ?? text.slice(0, 320).split(nextField)[0])
    .replace(/^\s*(?:(?:number|no\.?)\s+)?(?:එක|එය|අංකය|எண்)(?=\s|[,.!?])/iu, "");
  const marker = [...section.matchAll(endingMarker)].at(-1);
  if (!marker) {
    const cues = [...section.matchAll(correction)];
    const final = cues.length ? section.slice(cues.at(-1).index + cues.at(-1)[0].length) : section;
    const fullNumbers = numberRuns(final).filter((value) => validNic.test(value));
    if (fullNumbers.length === 1) return { value: fullNumbers[0] };
    if (knownEnding) {
      const prefix = parseGroups(final.trim().replace(/^(?:it's|it is|the first digits are|මුල් ඉලක්කම්)\s+/iu, "").replace(/[.!?,。]+$/u, ""));
      if (prefix && /^\d+$/.test(prefix) && validNic.test(prefix + knownEnding)) {
        return { value: prefix + knownEnding, ending: knownEnding, combined: true };
      }
    }
    return null;
  }
  const source = section.slice(marker.index + marker[0].length);
  const count = marker.groups.count;
  const endings = numberRuns(source).filter((value) => /^\d{2,8}[VX]?$/.test(value) &&
    (!count || value.replace(/[VX]$/, "").length === Number(readDictatedDigits(count))));
  if (endings.length !== 1) return null;
  const [ending] = endings;

  const originals = numberRuns(section.slice(0, marker.index));
  const fullNumbers = originals.filter((value) => validNic.test(value));
  const base = fullNumbers.length === 1 ? fullNumbers[0] : originals.length === 0 ? previous : null;
  const amended = applyNicEnding(base, ending);
  if (amended) return { value: amended, ending };
  if (/[VX]$/.test(ending) && !fullNumbers.length) {
    const needed = 10 - ending.length;
    // Require an overlapping digit when a noisy first reading did not yield a complete NIC.
    const prefixes = new Set(originals.map((value) => value.replace(/[VX]$/, ""))
      .filter((digits) => digits.length > needed && digits.length < 9 && digits[needed] === ending[0])
      .map((digits) => digits.slice(0, needed)));
    if (prefixes.size === 1) return { value: [...prefixes][0] + ending, ending, combined: true };
  }
  return { ending };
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
  return applyNicEnding(originals[0], statedSuffix) ?? fallback;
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

function formatVerifiedNicEnding(raw, cleaned) {
  const ending = spokenNicSuffix(raw, true);
  if (!ending || spokenNicSuffix(cleaned, true) !== ending) return cleaned;

  const section = nicSection(cleaned, true);
  const marker = [...section.matchAll(endingMarker)].at(-1);
  const start = cleaned.indexOf(section);
  if (!marker || start !== cleaned.lastIndexOf(section)) return cleaned;

  const afterMarker = start + marker.index + marker[0].length;
  const tail = cleaned.slice(afterMarker);
  const leading = tail.match(/^\s*/u)[0].length;
  const phrase = tail.slice(leading).split(/[.!?,;\n]/u, 1)[0];
  const tokens = [...phrase.matchAll(/[^\s]+/gu)].slice(0, 10);
  for (const token of tokens) {
    const length = token.index + token[0].length;
    if (parseGroups(phrase.slice(0, length)) !== ending) continue;
    const from = afterMarker + leading;
    return cleaned.slice(0, from) + ending + cleaned.slice(from + length);
  }
  return cleaned;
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

module.exports = { resolveSpokenNic, spokenNicSuffix, formatVerifiedNicEnding, inferLegacyNic, expectedNicReply, validNic };
