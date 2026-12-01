"use strict";

const hours = {
  එක: 1, දෙක: 2, තුන: 3, හතර: 4, පහ: 5, හය: 6, හත: 7,
  අට: 8, නවය: 9, නමය: 9, දහය: 10, එකොළහ: 11, දොළහ: 12,
};
const timePattern = new RegExp(
  String.raw`(?<!\d)([01]?\d|2[0-3])\s*[:.]\s*([0-5]\d)(?!\d)` +
  `|(?<![\\p{L}\\p{M}])(${Object.keys(hours).join("|")})(?:යි)?[ \\t]+(හමාර(?:ට)?|තිහ(?:යි|ට)?|පහළොව(?:යි|ට)?|හතළිස් පහ(?:යි|ට)?)(?![\\p{L}\\p{M}])`,
  "gu",
);
const correctionCue = /(?:\b(?:sorry|i mean|make it|actually|instead)\b|\bno\b(?=\s*[,!.]|\s*$)|(?<![\p{L}\p{M}])(?:නැහැ|නෑ|නැ|සොරි|වෙනුවට)(?![\p{L}\p{M}]))/iu;
const morning = /උදේ|පෙරවරු|\ba\.?m\.?\b/iu;
const afternoon = /හවස|සවස|පස්වරු|\bp\.?m\.?\b/iu;

function correctedVisitTime(text) {
  const times = [...text.matchAll(timePattern)];
  let corrected = null;
  for (let i = 1; i < times.length; i++) {
    const earlier = times[i - 1];
    const later = times[i];
    const bridge = text.slice(earlier.index + earlier[0].length, later.index);
    if (bridge.length > 65 || !correctionCue.test(bridge)) continue;
    const localContext = text.slice(Math.max(0, earlier.index - 25), later.index + later[0].length + 8);
    let hour = later[1] === undefined ? hours[later[3]] : Number(later[1]);
    const spokenMinutes = later[4];
    const minutes = later[2] ?? (spokenMinutes.startsWith("පහළොව") ? "15" : spokenMinutes.startsWith("හතළිස්") ? "45" : "30");
    if (afternoon.test(localContext) && !morning.test(localContext) && hour < 12) hour += 12;
    if (morning.test(localContext) && !afternoon.test(localContext) && hour === 12) hour = 0;
    corrected = `${String(hour).padStart(2, "0")}:${minutes}`;
  }
  return corrected;
}

module.exports = { correctedVisitTime };
