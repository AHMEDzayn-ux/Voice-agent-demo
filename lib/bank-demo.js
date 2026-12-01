"use strict";

const { readDictatedDigits } = require("./dictated-digits.js");
const { resolveSpokenNic, inferLegacyNic, expectedNicReply, validNic } = require("./spoken-nic.js");
const { spokenSplitRupees } = require("./payment-transcript.js");
const { correctedVisitTime, statedClockTime } = require("./spoken-visit-time.js");
const { serviceCopy, serviceResult, confirmOffer, clinicNic } = require("./demo-services.js");

const customers = Object.freeze({
  "0045889210": { balance: 67425, dispute: { reference: "DEMO-1042", amount: 28550 } },
  "0073114206": { balance: 12380, dispute: null },
});
const demoBankNic = "942561235V";
const actions = ["balance", "dispute", "hours", "lost_card", "technician", "prescription", "help"];
const accountLabel = /\baccount(?:\s+(?:number|no\.?))?|(?:අකවුන්ට්|එකවුන්ට්)(?:\s+නම්බර්)?|ගිණුම්\s+අංකය|கணக்கு(?:\s+எண்)?/giu;
const correction = /\b(?:sorry|actually|correction|i mean|no)\b|(?<![\p{L}\p{M}])(?:නෑ|නැහැ|සොරි|இல்லை|மன்னிக்கவும்)(?![\p{L}\p{M}])/giu;
const hesitation = /^(?:[\s,.:;!…—–-]|ආ|අහ්|ම්|uh|um)*$/iu;
const numberPrefix = /^[\s,.:;!…—–-]*(?:(?:ඔව්|හරි|yes|yeah|ஆம்|ஆமாம்|சரி)[\s,.:;!…—–-]+)?(?:(?:is\b|it['’]s\b|එක\s|එය\s|எண்\s)\s*)?/iu;
const numberTail = /^[\s.?!,。…]*$/u;
const nextField = /\b(?:NIC|phone|email|LKR|Rs|balance|payment)\b|රුපියල්|ඊමේල්|இருப்பு|ரூபாய்/iu;
const phoneLabel = /\b(?:phone|telephone)(?:\s+number)?\b|දුරකථන\s*අංකය|தொலைபேசி\s+எண்/iu;
const nicMention = /\bNIC\b|එන්\s*අයි\s*සී|அடையாள\s+எண்/iu;
const balanceCue = /\bbalance\b|ශේෂය?|බැලන්ස්|இருப்பு|மீதி/giu;
const endingPrefix = /^(?:(?:ආ\s+)?(?:නෑ|නැහැ|සොරි|no|sorry|actually|இல்லை)[\s,.:;!…—–-]+)*(?:අන්තිමට|අන්තිම\s+ඉලක්කම්|අවසානයට|අගට|අග\s+ඉලක්කම්|(?:the\s+)?(?:last\s+(?:(?<count>[1-9]|one|two|three|four|five|six|seven|eight|nine)\s+)?digits?|ending)|ends?\s+(?:with|in)|கடைசியில்|கடைசி\s+இலக்கங்கள்)[\s,.:;!…—–-]+(?:(?:(?:එන්න|වෙන්න)\s+ඕන(?:ි|ේ|ෙ)?|තියෙන්නේ|(?:should\s+be|are|is)|வர\s+வேண்டும்)[\s,.:;!…—–-]+)?/iu;
const singleDigits = {
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  பூஜ்ஜியம்: "0", சுழியம்: "0", ஒன்று: "1", இரண்டு: "2", மூன்று: "3", நான்கு: "4", ஐந்து: "5",
  ஆறு: "6", ஏழு: "7", எட்டு: "8", ஒன்பது: "9",
};

const lines = {
  si: {
    ask: "ඔයාගේ සම්පූර්ණ ගිණුම් අංකය ඉලක්කමෙන් ඉලක්කමට කියන්න පුළුවන්ද?",
    askDisputeId: "ඔයාගේ සම්පූර්ණ NIC අංකය හෝ ගිණුම් අංකය කියන්න පුළුවන්ද?",
    confirm: (digits) => `මට ඇහුණේ ගිණුම් අංකය ${digits}. ඒක හරිද?`,
    confirmEnding: (digits) => `හරි, අන්තිමට ${digits}. ඒක හරිද?`,
    wrong: "ඒ අංකයට ගිණුමක් හොයාගන්න බැරි වුණා. සම්පූර්ණ අංකය ආයෙත් කියන්න පුළුවන්ද?",
    balance: (amount) => `ඔයාගේ ගිණුමේ දැන් තියෙන්නේ රුපියල් ${amount} යි.`,
    dispute: ({ amount, reference }) => `රුපියල් ${amount} ක ගෙවීම ගැන තවම විමර්ශනය කරනවා. පැමිණිලි අංකය ${reference}.`,
    confirmAmount: "මට ඇහුණු මුදල පැමිණිල්ලේ මුදලට ගැළපෙන්නේ නැහැ. රුපියල් ගණන ආයෙත් කියන්න පුළුවන්ද?",
    noDispute: "ඔයාගේ ගිණුමට දැනට ගෙවීම් පැමිණිල්ලක් නැහැ.",
    hours: "අපේ ශාඛාව සතියේ දවස්වල උදේ නවයේ ඉඳන් හවස තුන වෙනකම් ඇරලා තියෙනවා.",
    lost_card: "කාඩ්පත නැතිවෙලා නම්, බැංකුවේ කාඩ් සේවාවට දැන්ම කතා කරන්න.",
    help: "ගිණුමේ ශේෂය, ගෙවීමක් ගැන දාපු පැමිණිල්ලක් හෝ ශාඛාවේ වේලාවන් ගැන අහන්න පුළුවන්. මොනවද බලන්න ඕනේ?",
    retry: "මුලින්ම ගිණුම් අංකය කියන්න පුළුවන්ද?",
  },
  ta: {
    ask: "உங்கள் முழுக் கணக்கு எண்ணை ஒவ்வொரு இலக்கமாகச் சொல்ல முடியுமா?",
    askDisputeId: "உங்கள் முழு அடையாள அட்டை எண்ணையோ கணக்கு எண்ணையோ சொல்ல முடியுமா?",
    confirm: (digits) => `நான் கேட்ட கணக்கு எண் ${digits}. அது சரியா?`,
    confirmEnding: (digits) => `சரி, கடைசி இலக்கங்கள் ${digits}. சரியா?`,
    wrong: "அந்த எண்ணில் கணக்கு கிடைக்கவில்லை. முழு எண்ணையும் மீண்டும் சொல்ல முடியுமா?",
    balance: (amount) => `உங்கள் கணக்கில் தற்போது ${amount} இலங்கை ரூபாய் இருக்கிறது.`,
    dispute: ({ amount, reference }) => `${amount} ரூபாய் செலுத்திய புகார் இன்னும் பரிசீலனையில் உள்ளது. புகார் எண் ${reference}.`,
    confirmAmount: "நான் கேட்ட தொகை புகாரில் உள்ள தொகையுடன் பொருந்தவில்லை. தொகையை மீண்டும் சொல்ல முடியுமா?",
    noDispute: "இந்தக் கணக்கில் நிலுவையில் பணம் செலுத்தல் புகார் எதுவும் இல்லை.",
    hours: "எங்கள் கிளை வார நாட்களில் காலை ஒன்பது மணி முதல் பிற்பகல் மூன்று மணி வரை திறந்திருக்கும்.",
    lost_card: "அட்டை தொலைந்திருந்தால் வங்கியின் அட்டைச் சேவையை உடனடியாக அழையுங்கள்.",
    help: "கணக்கு இருப்பு, பணம் செலுத்திய புகாரின் நிலை அல்லது கிளை நேரம் பற்றிக் கேட்கலாம். என்ன உதவி வேண்டும்?",
    retry: "முதலில் உங்கள் கணக்கு எண்ணைச் சொல்ல முடியுமா?",
  },
  en: {
    ask: "Could you say the full account number, one digit at a time?",
    askDisputeId: "Could you tell me your full NIC or account number?",
    confirm: (digits) => `I heard account number ${digits}. Is that right?`,
    confirmEnding: (digits) => `Got it. The number ends in ${digits}. Is that right?`,
    wrong: "I couldn't find an account with that number. Could you say the full number again?",
    balance: (amount) => `Your available balance is ${amount} Sri Lankan rupees.`,
    dispute: ({ amount, reference }) => `We're still looking into the payment of ${amount} Sri Lankan rupees. Your reference number is ${reference}.`,
    confirmAmount: "The amount I heard differs from the payment on file. Could you repeat the amount in rupees?",
    noDispute: "I couldn't find any open payment disputes on your account.",
    hours: "Our branch is open on weekdays from nine in the morning to three in the afternoon.",
    lost_card: "If you've lost your card, call the bank's card service straight away.",
    help: "I can check your balance, a payment dispute, or branch hours. What can I help you with?",
    retry: "Could you give me your account number first?",
  },
};

function readbackAnswer(text) {
  const phrase = text.normalize("NFC").toLowerCase().replace(/’/g, "'").replace(/[,.!?。]+/gu, " ").trim().replace(/\s+/g, " ");
  if (/^(?:(?:yes|yeah|yep|okay)(?: (?:it is(?: correct| right)?|that's (?:right|correct)|correct|right))?|that's (?:right|correct)|correct|right|ඔව්(?: ඒක හරි| හරි)?|හරි|ඒක හරි|ஆம்(?: சரிதான்| சரி)?|ஆமாம்|சரி(?:தான்)?|அது சரி)$/u.test(phrase)) return true;
  if (/^(?:no(?: (?:that's (?:wrong|not right|not correct)|it isn't))?|that's (?:wrong|not right|not correct)|නෑ|නැහැ|නැ|ඒක වැරදියි|නෑ ඒක වැරදියි|இல்லை(?: அது தவறு)?|தவறு)$/u.test(phrase)) return false;
  return null;
}

function spokenSlotConfirmation(text) {
  return readbackAnswer(text) === true || /^(?:yes[, ]+please|(?:yes[, ]+)?(?:please\s+)?(?:confirm|book)(?:\s+(?:it|(?:the|that)\s+(?:slot|visit|delivery|appointment)))?|ඔව්[,. ]+තහවුරු කරන්න|තහවුරු කරන්න|ஆம்[,. ]+உறுதிசெய்யுங்கள்|உறுதிசெய்யுங்கள்)[.!?。]*$/iu.test(text.trim());
}

function numberGroup(text) {
  // Consume a number run after the account label and stop at the first non-number word.
  const prefix = text.match(numberPrefix)[0].length;
  const matches = [...text.slice(prefix).toLowerCase().matchAll(/\d+|[\p{L}\p{M}]+/gu)];
  const tokens = matches.map(([word]) => Object.hasOwn(singleDigits, word) ? singleDigits[word] : word);
  let parsed = null;
  for (let end = 1; end <= Math.min(tokens.length, 26); end++) {
    const digits = readDictatedDigits(tokens.slice(0, end).join(" "));
    if (digits?.length > 10) return null;
    if (digits?.length === 10) parsed = { digits, end: prefix + matches[end - 1].index + matches[end - 1][0].length };
    if (!digits && parsed) break;
  }
  return parsed;
}

function dictatedAccountReply(text) {
  const parsed = numberGroup(text);
  return parsed && numberTail.test(text.slice(parsed.end)) ? parsed.digits : null;
}

function correctedAccountEnding(text, previous) {
  if (!/^\d{10}$/.test(previous ?? "")) return null;
  const prefix = text.trim().match(endingPrefix);
  if (!prefix) return null;
  const ending = text.trim().slice(prefix[0].length);
  if (!/^[\p{L}\p{M}\d\s,.!?–—-]+$/u.test(ending)) return null;
  const words = ending.toLowerCase().match(/\d+|[\p{L}\p{M}]+/gu) || [];
  const digits = readDictatedDigits(words.map((word) => Object.hasOwn(singleDigits, word) ? singleDigits[word] : word).join(" "));
  const count = prefix.groups.count?.toLowerCase();
  if (!/^\d{1,9}$/.test(digits ?? "") || (count && digits.length !== Number(singleDigits[count] ?? count))) return null;
  return { account: previous.slice(0, -digits.length) + digits, digits };
}

function readAccount(text, expectingAccount = false) {
  const labels = [...text.matchAll(accountLabel)];
  if (!labels.length && !expectingAccount) return null;
  const start = labels.length ? labels.at(-1).index + labels.at(-1)[0].length : 0;
  const phrase = text.slice(start).split(nextField)[0].replace(/^\s*(?:එක|எண்)\s*/u, "");
  let group = numberGroup(phrase);
  for (const match of phrase.matchAll(correction)) {
    if (group && !hesitation.test(phrase.slice(group.end, match.index))) break;
    if (!group && match.index > 85) break;
    const start = match.index + match[0].length;
    const update = numberGroup(phrase.slice(start));
    group = update && { ...update, end: update.end + start };
  }
  return group?.digits ?? null;
}

function readBalanceAccount(text) {
  const cue = [...text.matchAll(balanceCue)].at(-1);
  if (!cue) return null;
  const afterCue = text.slice(cue.index + cue[0].length);
  const laterFields = /\b(?:phone|mobile|email|NIC|LKR|rupees|payment)\b|දුරකථන|ෆෝන්|රුපියල්|එන්\s*අයි\s*සී|தொலைபேசி/iu;
  if (laterFields.test(afterCue)) return null;
  const revision = [...afterCue.matchAll(correction)].at(-1);
  const candidate = revision ? afterCue.slice(revision.index + revision[0].length)
    : afterCue.replace(/^\s*(?:(?:එක\s+)?බලන්න\s+පුළුවන්ද|කීයද|is\s+what)\s*[?.!,]*/iu, "");
  return dictatedAccountReply(candidate);
}

function classifyRules(text) {
  if (/\b(?:transfer|withdraw|refund|send money)\b|මුදල්\s+මාරු|பணம்\s+அனுப்ப/iu.test(text)) return "help";
  if (/\b(?:prescription|clinic)\b|බෙහෙත්\s+වට්ටෝරුව|සායන|மருந்துச்\s*சீட்டு/iu.test(text)) return "prescription";
  if (/\b(?:technician|outage|router)\b|ටෙක්නිෂන්|රවුටර්|අන්තර්ජාල.*වැඩ\s*කරන්නේ\s*නැ|இணைய.*(?:வேலை|இயங்க)/iu.test(text)) return "technician";
  if ([...text.matchAll(balanceCue)].length) return "balance";
  if (/\b(?:dispute|merchant|debited|deduct)\b|ගෙවීම්\s+පැමිණිල්ල|වෙළෙන්දා|முறையீடு|வணிகர்|புகார்/iu.test(text)) return "dispute";
  if (/credit\s+card|ක්[‍\s]*ර[ෙැ]?ඩිට්\s+කාඩ්/iu.test(text) &&
      /transaction|payment|ට්[‍\s]*රාන්ස්|ගෙවීම|පේමන්ට්/iu.test(text)) return "dispute";
  if (/\b(?:hours|opening|branch\s+time)\b|ශාඛාව.*(?:වේලාව|විවෘත)|கிளை.*(?:நேரம்|திற)/iu.test(text)) return "hours";
  if (/\b(?:lost|stolen|block)\b.*\bcard\b|කාඩ්.*නැති|அட்டை.*தொலை/iu.test(text)) return "lost_card";
  return "help";
}

function readAmount(text) {
  const split = spokenSplitRupees(text);
  if (split) return split;
  const before = /(?:රුපියල්|\bLKR|\bRs\.?)\s*([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,7})(?:\.([0-9]{2}))?(?!\d)/giu;
  const after = /(?<!\d)([1-9]\d{0,2}(?:,\d{3})+|[1-9]\d{0,7})(?:\.([0-9]{2}))?\s*(?:ரூபாய்|rupees\b)/giu;
  const values = new Set([...text.matchAll(before), ...text.matchAll(after)].map(([, amount, cents]) =>
    amount.replaceAll(",", "") + (cents ? `.${cents}` : "")));
  return values.size === 1 ? [...values][0] : null;
}

function readPhone(text) {
  const label = phoneLabel.exec(text);
  return label ? numberGroup(text.slice(label.index + label[0].length).split(nextField)[0])?.digits ?? null : null;
}

function exactNic(text, expectingNic) {
  const labeled = resolveSpokenNic(text);
  if (labeled || !expectingNic) return labeled;
  const correction = /^(?:no|sorry|actually|නෑ|නැහැ|සොරි|இல்லை)[,.\s]+(?:(?:it['’]s|it is)\s+)?/iu;
  const raw = text.trim().replace(correction, "").replace(/[.!?。]+$/u, "").replace(/[\s-]/g, "").toUpperCase();
  return validNic.test(raw) ? raw : null;
}

function pendingNicReply(text, state) {
  if (!["dispute", "prescription"].includes(state.pending) || classifyRules(text) !== "help") return null;
  const previous = state.identityKind?.endsWith("_nic") ? state.account : null;
  return expectedNicReply(text, previous, state.nicEnding);
}

function identityFor(intent, account, nic) {
  if (intent === "prescription") return { id: nic, kind: "clinic_nic" };
  if (intent === "dispute" && !account && nic) return { id: nic, kind: "bank_nic" };
  return { id: account, kind: "account" };
}

function findCustomer(id, kind) {
  if (kind === "clinic_nic") return id === clinicNic ? { nic: clinicNic } : null;
  if (kind === "bank_nic") return id === demoBankNic ? customers["0045889210"] : null;
  return customers[id];
}

function finishAction(action, entry, dictionary, details = {}) {
  if (action === "balance") {
    return { reply: dictionary.balance(entry.balance.toLocaleString("en-LK")),
      tool: { name: "get_balance", status: "Completed", result: `Available balance · LKR ${entry.balance.toLocaleString("en-LK")}` } };
  }
  const dispute = entry.dispute;
  if (dispute && details.amount && Number(details.amount) !== dispute.amount) {
    return { reply: dictionary.confirmAmount,
      tool: { name: "get_dispute_status", status: "Clarification needed", result: "The caller amount differs from the demo case." } };
  }
  return { reply: dispute ? dictionary.dispute({ ...dispute, amount: dispute.amount.toLocaleString("en-LK") }) : dictionary.noDispute,
    tool: { name: "get_dispute_status", status: "Completed", result: dispute
      ? `${dispute.reference} · LKR ${dispute.amount.toLocaleString("en-LK")} · Under review`
      : "No open dispute" } };
}

function complete(intent, id, kind, customer, details, language) {
  const result = ["technician", "prescription"].includes(intent)
    ? serviceResult(intent, id, details, language) : finishAction(intent, customer, lines[language], details);
  return { ...result, state: { verified: id, verifiedKind: kind, lastIntent: intent, details, offer: result.offer },
    verified: id, verifiedKind: kind, intent };
}

function route({ text, intent, state, language, confirmIdentity, ending, nicReply, book = false }) {
  const dictionary = lines[language];
  const domain = serviceCopy[language];
  if (book) return confirmOffer(state, language);
  if (confirmIdentity !== undefined) {
    if (!state.pending || !state.account) return { state, reply: dictionary.retry };
    const kind = state.identityKind || "account";
    const waiting = { state: { ...state, account: null }, intent: state.pending };
    if (!confirmIdentity) {
      return { ...waiting, reply: kind === "account" ? dictionary.ask : domain.askNic,
        tool: { name: "verify_demo_customer", status: "Waiting for confirmation", result: "Waiting for the caller to repeat the number." } };
    }
    const customer = findCustomer(state.account, kind);
    if (!customer) {
      return { ...waiting,
        reply: kind === "account" ? dictionary.wrong : domain.wrongNic,
        tool: { name: "verify_demo_customer", status: "Number not found", result: "No matching demo record. Waiting for the full number again." } };
    }
    return complete(state.pending, state.account, kind, customer, state.details || {}, language);
  }

  if (state.pending && intent === "help") intent = state.pending;
  if (intent === "help" && state.verified && (
    (state.lastIntent === "technician" && statedClockTime(text)) ||
    (state.lastIntent === "prescription" && (statedClockTime(text, true) || readPhone(text))) ||
    (state.lastIntent === "dispute" && readAmount(text))
  )) {
    intent = state.lastIntent;
  }
  const directAccount = readAccount(text, Boolean(state.pending && intent !== "prescription"));
  const collectsNic = ["dispute", "prescription"].includes(intent);
  const observedNic = collectsNic ? nicReply ?? (nicMention.test(text) ? expectedNicReply(text) : null) : null;
  const exact = collectsNic ? exactNic(text, state.pending === intent) : null;
  const nic = observedNic?.ending ? observedNic.value ?? null : exact ?? observedNic?.value ?? null;
  const account = ending?.account ?? (nicReply && ![...text.matchAll(accountLabel)].length ? null : directAccount)
    ?? (intent === "balance" ? readBalanceAccount(text) : null);
  const nicEnding = observedNic?.ending ?? (state.pending === intent ? state.nicEnding : null);
  const prior = intent === state.pending || intent === state.lastIntent ? state.details || {} : {};
  const details = {
    ...(intent === "dispute" ? { amount: readAmount(text) || prior.amount } : {}),
    ...(intent === "technician" ? { visitTime: correctedVisitTime(text) || statedClockTime(text) || prior.visitTime } : {}),
    ...(intent === "prescription" ? { phone: readPhone(text) || prior.phone, deadline: statedClockTime(text, true) || prior.deadline } : {}),
  };
  const fields = { account, ...details, ...(collectsNic
    ? { nic, nicEnding: observedNic?.ending ?? (!nic ? nicEnding : null), nicReassembled: observedNic?.combined === true,
      possibleNic: nic || nicEnding ? null : inferLegacyNic(text, true) } : {}) };
  // A topic change supersedes any unanswered readback or slot question.
  if (intent === "hours") return { state: { verified: state.verified, verifiedKind: state.verifiedKind }, intent, fields,
    reply: dictionary.hours, tool: { name: "get_branch_hours", status: "Completed", result: "Weekdays · 09:00–15:00" } };
  if (intent === "lost_card" || intent === "help") return {
    state: { verified: state.verified, verifiedKind: state.verifiedKind, lastIntent: state.lastIntent, details: state.details },
    intent, fields, reply: dictionary[intent],
  };
  const { id, kind } = identityFor(intent, account, nic);
  const verifiedKind = state.verifiedKind || "account";
  const matchingScope = verifiedKind === kind || (verifiedKind === "bank_nic" && intent === "dispute" && !id);
  const suppliedIdentifier = id || [...text.matchAll(accountLabel)].length > 0 || nicMention.test(text);
  if (state.verified && matchingScope && (id === state.verified || !suppliedIdentifier)) {
    return { ...complete(intent, state.verified, verifiedKind, findCustomer(state.verified, verifiedKind), details, language), fields };
  }
  const toolNames = { balance: "get_balance", dispute: "get_dispute_status", technician: "get_outage_ticket", prescription: "get_prescription_delivery" };
  const tool = { name: toolNames[intent], status: "Waiting for confirmation",
    result: id ? "Waiting for the caller to confirm the number."
      : nicEnding ? "Recognized an NIC ending. Waiting for the missing digits."
      : intent === "prescription" ? "A complete NIC is required."
        : intent === "dispute" ? "A complete account number or linked demo NIC is required." : "A complete account number is required." };
  const needsNicRepair = !id && collectsNic && state.pending === intent && (!observedNic?.ending || observedNic.ending === state.nicEnding);
  const retries = needsNicRepair ? Math.min((state.nicRetries || 0) + 1, 3) : 0;
  const next = { pending: intent, account: id, identityKind: kind, details,
    ...(!id && nicEnding ? { nicEnding } : {}), ...(retries ? { nicRetries: retries } : {}) };
  if (!id) {
    let reply = intent === "prescription" ? domain.askNic : intent === "dispute" ? dictionary.askDisputeId : dictionary.ask;
    if (collectsNic) {
      const prefixLength = /[VX]$/.test(nicEnding ?? "") ? 10 - nicEnding.length : 0;
      if (retries >= 3) reply = domain.waitForNic;
      else if (retries === 2) reply = intent === "dispute" && (!nicEnding || prefixLength) ? domain.offerAccountInstead : domain.offerTypedNic;
      else if (retries === 1) {
        reply = prefixLength ? domain.retryNicPrefix(prefixLength)
          : nicEnding && intent === "dispute" ? domain.offerAccountInstead : domain.askNicAgain;
      } else if (nicEnding) {
        const spokenEnding = [...nicEnding].join(" ");
        reply = prefixLength ? domain.askNicPrefix(spokenEnding, prefixLength) : domain.askNicWithEnding(spokenEnding);
      }
    }
    return { state: next, intent, fields, reply, tool };
  }
  const spoken = [...id].join(" ");
  return { state: next, intent, fields, confirmation: id, confirmationKind: kind,
    reply: ending ? dictionary.confirmEnding([...ending.digits].join(" "))
      : kind === "account" ? dictionary.confirm(spoken) : domain.confirmNic(spoken), tool };
}

module.exports = { actions, lines, classifyRules, route, readAccount, dictatedAccountReply, correctedAccountEnding, pendingNicReply, readbackAnswer, spokenSlotConfirmation };
