"use strict";

const { readDictatedDigits } = require("./dictated-digits.js");
const { resolveSpokenNic, inferLegacyNic, validNic } = require("./spoken-nic.js");
const { spokenSplitRupees } = require("./payment-transcript.js");
const { correctedVisitTime, statedClockTime } = require("./spoken-visit-time.js");
const { serviceCopy, serviceResult, confirmOffer, clinicNic } = require("./demo-services.js");

const customers = Object.freeze({
  "0045889210": { code: "2468", balance: 67425, dispute: { reference: "DEMO-1042", amount: 28550 } },
  "0073114206": { code: "1357", balance: 12380, dispute: null },
});
const demoBankNic = "942561235V";
const actions = ["balance", "dispute", "hours", "lost_card", "technician", "prescription", "help"];
const accountLabel = /\baccount(?:\s+(?:number|no\.?))?|(?:අකවුන්ට්|එකවුන්ට්)(?:\s+නම්බර්)?|ගිණුම්\s+අංකය|கணக்கு(?:\s+எண்)?/giu;
const correction = /\b(?:sorry|actually|correction|i mean|no)\b|(?<![\p{L}\p{M}])(?:නෑ|නැහැ|සොරි|இல்லை|மன்னிக்கவும்)(?![\p{L}\p{M}])/giu;
const hesitation = /^(?:[\s,.:;!…—–-]|ආ|අහ්|ම්|uh|um)*$/iu;
const nextField = /\b(?:NIC|phone|email|LKR|Rs|balance|payment)\b|රුපියල්|ඊමේල්|இருப்பு|ரூபாய்/iu;
const phoneLabel = /\b(?:phone|telephone)(?:\s+number)?\b|දුරකථන\s*අංකය|தொலைபேசி\s+எண்/iu;
const nicMention = /\bNIC\b|එන්\s*අයි\s*සී|அடையாள\s+எண்/iu;
const singleDigits = {
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  பூஜ்ஜியம்: "0", சுழியம்: "0", ஒன்று: "1", இரண்டு: "2", மூன்று: "3", நான்கு: "4", ஐந்து: "5",
  ஆறு: "6", ஏழு: "7", எட்டு: "8", ஒன்பது: "9",
};

const lines = {
  si: {
    ask: "කරුණාකර demo ගිණුම් අංකය ඉලක්කම් වශයෙන් කියන්න හෝ ටයිප් කරන්න.",
    askDisputeId: "කරුණාකර සම්පූර්ණ demo NIC අංකය හෝ demo ගිණුම් අංකය නැවත කියන්න හෝ ටයිප් කරන්න.",
    confirm: (digits) => `මට ඇසුණු ගිණුම් අංකය ${digits}. අංකය හරි නම් demo කේතයේ ඉලක්කම් හතර කියන්න හෝ ටයිප් කරන්න.`,
    wrong: "ගිණුම් අංකය සහ demo කේතය ගැළපුණේ නැහැ. අංකය නැවත පරීක්ෂා කරන්න.",
    balance: (amount) => `ඔබගේ demo ගිණුමේ පවතින ශේෂය රුපියල් ${amount} යි.`,
    dispute: ({ amount, reference }) => `රුපියල් ${amount} ක ගෙවීම ගැන විමර්ශනය තවම සිදුවෙනවා. demo යොමු අංකය ${reference}.`,
    confirmAmount: "මට ඇසුණු මුදල demo පැමිණිල්ලේ මුදලට ගැළපෙන්නේ නැහැ. රුපියල් ගණන නැවත කියන්න.",
    noDispute: "මෙම demo ගිණුමට විවෘත ගෙවීම් පැමිණිල්ලක් නැහැ.",
    hours: "මෙම demo ශාඛාව සතියේ දිනවල උදේ නවයේ සිට සවස තුන දක්වා විවෘතයි.",
    lost_card: "කාඩ්පත නැති වී ඇත්නම් බැංකුවේ නිල කාඩ් සේවාව වහාම අමතන්න. මෙම demo එකෙන් කාඩ්පත අවහිර කරන්නේ නැහැ.",
    help: "මට demo ගිණුම් ශේෂය, ගෙවීම් පැමිණිල්ලක තත්ත්වය හෝ ශාඛා වේලාවන් පරීක්ෂා කරන්න පුළුවන්. ඔබට අවශ්‍ය මොනවාද?",
    retry: "නැවත ආරම්භ කර demo ගිණුම් අංකය දෙන්න.",
  },
  ta: {
    ask: "தயவுசெய்து மாதிரிக் கணக்கு எண்ணை இலக்கங்களாகச் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.",
    askDisputeId: "முழு மாதிரி அடையாள எண்ணை அல்லது கணக்கு எண்ணை மீண்டும் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.",
    confirm: (digits) => `நான் கேட்ட கணக்கு எண் ${digits}. எண் சரியாக இருந்தால் நான்கு இலக்க மாதிரிக் குறியீட்டைச் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.`,
    wrong: "கணக்கு எண்ணும் மாதிரிக் குறியீடும் பொருந்தவில்லை. எண்ணை மீண்டும் சரிபாருங்கள்.",
    balance: (amount) => `உங்கள் மாதிரிக் கணக்கின் கிடைக்கும் இருப்பு ${amount} இலங்கை ரூபாய்.`,
    dispute: ({ amount, reference }) => `${amount} ரூபாய் செலுத்திய புகார் இன்னும் பரிசீலனையில் உள்ளது. மாதிரிக் குறிப்பு எண் ${reference}.`,
    confirmAmount: "நான் கேட்ட தொகை மாதிரிப் புகாரில் உள்ள தொகையுடன் பொருந்தவில்லை. தொகையை மீண்டும் சொல்லுங்கள்.",
    noDispute: "இந்த மாதிரிக் கணக்கில் நிலுவையில் பணம் செலுத்தல் புகார் எதுவும் இல்லை.",
    hours: "இந்த மாதிரி வங்கிக் கிளை வார நாட்களில் காலை ஒன்பது மணி முதல் பிற்பகல் மூன்று மணி வரை திறந்திருக்கும்.",
    lost_card: "அட்டை தொலைந்தால் வங்கியின் அதிகாரப்பூர்வ அட்டைச் சேவையை உடனடியாக அழையுங்கள். இந்த மாதிரி உரையாடல் அட்டையை முடக்காது.",
    help: "மாதிரிக் கணக்கு இருப்பு, பணம் செலுத்திய புகாரின் நிலை அல்லது கிளை நேரம் பற்றி கேட்கலாம். என்ன உதவி வேண்டும்?",
    retry: "மீண்டும் தொடங்கி மாதிரிக் கணக்கு எண்ணைச் சொல்லுங்கள்.",
  },
  en: {
    ask: "Please say the demo account number digit by digit, or type it.",
    askDisputeId: "Please repeat your complete demo NIC or account number, or enter it as text.",
    confirm: (digits) => `I heard account ${digits}. If it’s correct, say or type the four-digit demo code.`,
    wrong: "The account and demo code did not match. Check the digits and try again.",
    balance: (amount) => `The available balance for your demo account is ${amount} Sri Lankan rupees.`,
    dispute: ({ amount, reference }) => `The payment dispute for ${amount} Sri Lankan rupees is under review. Your demo reference is ${reference}.`,
    confirmAmount: "The amount I heard differs from the demo dispute. Please repeat the amount in rupees.",
    noDispute: "This demo account has no open payment dispute.",
    hours: "This demo branch is open weekdays from nine in the morning to three in the afternoon.",
    lost_card: "If your card is lost, call your bank’s official card service immediately. This demo cannot block a card.",
    help: "I can check a demo balance, payment dispute status, or branch hours. Which would you like?",
    retry: "Start again and provide the demo account number.",
  },
};

function spokenCode(text) {
  const phrase = text.normalize("NFC").toLowerCase()
    .replace(/^(?:yes[,.!]?\s+|ඔව්[,.!]?\s+|ஆம்[,.!]?\s+)?(?:(?:my\s+)?(?:demo\s+)?(?:verification\s+)?(?:code|pin)(?:\s+is)?\s*[:.]?\s+|(?:demo\s+)?කේතය\s+|மாதிரிக்\s+குறியீடு\s+)?/u, "");
  const tokens = phrase.trim().match(/[\p{L}\p{M}]+|\d+|[^\s,.:!—–-]+/gu) || [];
  const digits = readDictatedDigits(tokens.map((word) => singleDigits[word] ?? word).join(" "));
  return /^\d{4}$/.test(digits || "") ? digits : null;
}

function spokenSlotConfirmation(text) {
  return /^(?:yes(?:[, ]+please)?|(?:yes[, ]+)?(?:please\s+)?(?:confirm|book)(?:\s+(?:it|(?:the|that)\s+(?:slot|visit|delivery|appointment)))?|ඔව්(?:[,. ]+තහවුරු කරන්න)?|තහවුරු කරන්න|ஆம்(?:[,. ]+உறுதிசெய்யுங்கள்)?|உறுதிசெய்யுங்கள்)[.!?。]*$/iu.test(text.trim());
}

function numberGroup(text) {
  // Consume a number run after the account label and stop at the first non-number word.
  const prefix = text.match(/^[\s,.:;!…—–-]*(?:(?:is\b|it['’]s\b|එක\s|එය\s|எண்\s)\s*)?/iu)[0].length;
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

function classifyRules(text) {
  if (/\b(?:transfer|withdraw|refund|send money)\b|මුදල්\s+මාරු|பணம்\s+அனுப்ப/iu.test(text)) return "help";
  if (/\b(?:prescription|clinic)\b|බෙහෙත්\s+වට්ටෝරුව|සායන|மருந்துச்\s*சீட்டு/iu.test(text)) return "prescription";
  if (/\b(?:technician|outage|router)\b|ටෙක්නිෂන්|රවුටර්|අන්තර්ජාල.*වැඩ\s*කරන්නේ\s*නැ|இணைய.*(?:வேலை|இயங்க)/iu.test(text)) return "technician";
  if (/\bbalance\b|ශේෂ|බැලන්ස්|இருப்பு|மீதி/iu.test(text)) return "balance";
  if (/\b(?:dispute|merchant|debited|deduct)\b|ගෙවීම්\s+පැමිණිල්ල|වෙළෙන්දා|முறையீடு|வணிகர்|புகார்/iu.test(text)) return "dispute";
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
  const raw = text.trim().replace(/[\s-]/g, "").toUpperCase();
  return resolveSpokenNic(text) || (expectingNic && validNic.test(raw) ? raw : null);
}

function identityFor(intent, account, nic) {
  if (intent === "prescription") return { id: nic, kind: "clinic_nic" };
  if (intent === "dispute" && !account && nic) return { id: nic, kind: "bank_nic" };
  return { id: account, kind: "account" };
}

function findCustomer(id, kind) {
  if (kind === "clinic_nic") return id === clinicNic ? { code: "8642" } : null;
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

function route({ text, intent, state, language, code, book = false }) {
  const dictionary = lines[language];
  const domain = serviceCopy[language];
  if (book) return confirmOffer(state, language);
  if (code !== undefined) {
    if (!state.pending || !state.account) return { state, reply: dictionary.retry };
    const kind = state.identityKind || "account";
    const customer = findCustomer(state.account, kind);
    if (!customer || customer.code !== code) {
      return { state, confirmation: state.account, confirmationKind: kind,
        reply: kind === "account" ? dictionary.wrong : domain.wrongNic,
        tool: { name: "verify_demo_customer", status: "Blocked", result: "The identifier and code did not match." } };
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
  const account = readAccount(text, Boolean(state.pending && intent !== "prescription"));
  const nic = ["dispute", "prescription"].includes(intent) ? exactNic(text, Boolean(state.pending)) : null;
  const prior = intent === state.pending || intent === state.lastIntent ? state.details || {} : {};
  const details = {
    ...(intent === "dispute" ? { amount: readAmount(text) || prior.amount } : {}),
    ...(intent === "technician" ? { visitTime: correctedVisitTime(text) || statedClockTime(text) || prior.visitTime } : {}),
    ...(intent === "prescription" ? { phone: readPhone(text) || prior.phone, deadline: statedClockTime(text, true) || prior.deadline } : {}),
  };
  const fields = { account, ...details, ...(intent === "dispute" || intent === "prescription"
    ? { nic, possibleNic: nic ? null : inferLegacyNic(text, true) } : {}) };
  if (intent === "hours") return { state, intent, fields,
    reply: dictionary.hours, tool: { name: "get_branch_hours", status: "Completed", result: "Weekdays · 09:00–15:00" } };
  if (intent === "lost_card" || intent === "help") return { state, intent, fields, reply: dictionary[intent] };
  const { id, kind } = identityFor(intent, account, nic);
  const verifiedKind = state.verifiedKind || "account";
  const matchingScope = verifiedKind === kind || (verifiedKind === "bank_nic" && intent === "dispute" && !id);
  const suppliedIdentifier = id || [...text.matchAll(accountLabel)].length > 0 || nicMention.test(text);
  if (state.verified && matchingScope && (id === state.verified || !suppliedIdentifier)) {
    return { ...complete(intent, state.verified, verifiedKind, findCustomer(state.verified, verifiedKind), details, language), fields };
  }
  const toolNames = { balance: "get_balance", dispute: "get_dispute_status", technician: "get_outage_ticket", prescription: "get_prescription_delivery" };
  const tool = { name: toolNames[intent], status: "Waiting for verification",
    result: id ? "Confirm the extracted identifier and enter the demo code."
      : intent === "prescription" ? "A complete NIC is required."
        : intent === "dispute" ? "A complete account number or linked demo NIC is required." : "A complete account number is required." };
  const next = { pending: intent, account: id, identityKind: kind, details };
  if (!id) {
    const reply = intent === "prescription" ? domain.askNic : intent === "dispute" ? dictionary.askDisputeId : dictionary.ask;
    return { state: next, intent, fields, reply, tool };
  }
  const spoken = [...id].join(" ");
  return { state: next, intent, fields, confirmation: id, confirmationKind: kind,
    reply: kind === "account" ? dictionary.confirm(spoken) : domain.confirmNic(spoken), tool };
}

module.exports = { actions, lines, classifyRules, route, readAccount, spokenCode, spokenSlotConfirmation };
