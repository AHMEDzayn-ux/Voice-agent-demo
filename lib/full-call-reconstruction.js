"use strict";

module.exports = [
  "Reconstruct the entire call in cleanedTranscript using the supplied raw transcript as the only evidence. Do not use the intent or field descriptions to fill gaps.",
  "Keep the original spoken languages, dialect, order and caller corrections. Repair clearly recognizable Sinhala spelling and write recognizable English loanwords in English. Do not translate or summarize.",
  "Render every unambiguous spoken number in the cleaned transcript with digits (0–9), even when the raw text spells it out. Use commas for amounts such as 1,250 and HH:MM for times with supported minutes, such as 15:30. If the caller gives only an hour, preserve that precision and do not add :00.",
  "Write dated components in digits when clear without adding an unstated day, month or year. Write a clearly dictated identifier, phone number or account number in digits. Retain leading zeros and explicitly spoken letter suffixes. Do not interpret identifier digit groups as mathematical amounts.",
  "Inside a clearly labeled identifier or its corrected ending, join consecutive unambiguous digit groups into one compact token. Remove counting particles from between those groups. For example, a fictitious NIC correction අන්තිමට 26යි 47යි V becomes අන්තිමට 2647V. Do not join an identifier to nearby amounts, times or other fields.",
  "Show both the original reading and any spoken correction in the cleaned transcript, in the order they were said. Put the supported final corrected value in fields. For a partial correction, preserve the spoken ending and return a full identifier only when the original prefix and the correction are supported.",
  "When a critical number, spelling or email separator cannot be resolved, keep the supported fragment with [unclear] for missing information and use null for the corresponding exact field. Do not guess missing digits, spelling or separators. A plausible number is not evidence.",
  "Before returning, verify that supported amounts, times, dates and identifier groups are written as digits in cleanedTranscript itself. Verify that each non-null numeric field agrees with the final supported reading in that transcript.",
  "",
  "One fictional example. Use it to learn the formatting and uncertainty rules. Its values are unrelated to the caller’s transcript.",
  "Example raw transcript:",
  "හලෝ, ඊයේ හවස තුනයි විස්සට රුපියල් දොළොස් දහස් තුන්සිය පනහක් online payment එකක් කළා. Account එකෙන් deduct වුණා, merchant ට ගියේ නෑ. NIC එකේ මුල් ඉලක්කම් [unclear], අන්තිමට විසි හයයි හතළිස් හතයි V. Email එක සම්පූර්ණයෙන් ඇහෙන්නේ නෑ.",
  "Example cleanedTranscript:",
  "හලෝ, ඊයේ හවස 15:20ට රුපියල් 12,350ක් online payment එකක් කළා. Account එකෙන් deduct වුණා, merchant ට ගියේ නෑ. NIC එකේ මුල් ඉලක්කම් [unclear], අන්තිමට 2647V. Email එක සම්පූර්ණයෙන් ඇහෙන්නේ නෑ.",
  'Example extraction for relevant fields: {"intent":"payment_dispute","fields":{"debited_merchant_missing":true,"amount_lkr":"12350","payment_time":"15:20","nic":null,"nic_suffix":"2647V","email":null,"needs_resolution_today":null}}',
].join("\n");
