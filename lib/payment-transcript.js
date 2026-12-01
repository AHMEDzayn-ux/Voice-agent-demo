"use strict";

// A single rupee phrase can contain a round hundred and its separately dictated remainder.
const splitRupees = /((?:රුපියල්|\bLKR|\bRs\.?)\s*)([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{2,7})ක්\s+([1-9]\d?)ක්(?![\p{L}\p{M}\d])/giu;
const loanwords = [
  [/ක්[\s‍]*ර[ෙැ]?ඩිට්\s+කාඩ්/gu, "credit card"],
  [/ඔන්ලයින්\s+පේමන්ට්/gu, "online payment"],
  [/එකවුන්ට්|අකවුන්ට්/gu, "account"],
  [/මර්න්ට්|මර්චන්ට්/gu, "merchant"],
  [/ඇප්/gu, "app"],
  [/((?:account)\s+එකෙන්\s+)දිඩක්(?=\s+වෙලා)/giu, "$1deduct"],
];

function mergedAmount(major, remainder) {
  const base = Number(major.replaceAll(",", ""));
  return base % 100 === 0 ? base + Number(remainder) : null;
}

function spokenSplitRupees(text) {
  const amounts = [...text.matchAll(splitRupees)].map(([, , major, remainder]) => mergedAmount(major, remainder));
  return amounts.length === 1 && amounts[0] !== null ? String(amounts[0]) : null;
}

function normalizePaymentTranscript(text) {
  let normalized = text.replace(splitRupees, (spoken, currency, major, remainder) => {
    const amount = mergedAmount(major, remainder);
    return amount === null ? spoken : `${currency}${amount.toLocaleString("en-US")} ක්`;
  });
  for (const [pattern, spelling] of loanwords) normalized = normalized.replace(pattern, spelling);
  return normalized;
}

function hasApproximateHour(text) {
  return /(?:හවස|උදේ|රෑ|දවල්)\s+(?:\d{1,2}|එකයි|දෙකයි|තුනයි|හතරයි|පහයි|හයයි|හතයි|අටයි|නවයයි|දහයයි|එකොළහයි|දොළහයි)\s*(?:ට\s*)?විතර/u.test(text);
}

module.exports = { spokenSplitRupees, normalizePaymentTranscript, hasApproximateHour };
