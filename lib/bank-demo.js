"use strict";

const { readDictatedDigits } = require("./dictated-digits.js");
const { resolveSpokenNic, inferLegacyNic } = require("./spoken-nic.js");
const { spokenSplitRupees } = require("./payment-transcript.js");

const customers = Object.freeze({
  "0045889210": { code: "2468", balance: 67425, dispute: { reference: "DEMO-1042", amount: 28550 } },
  "0073114206": { code: "1357", balance: 12380, dispute: null },
});
const actions = ["balance", "dispute", "hours", "lost_card", "help"];
const accountLabel = /\baccount(?:\s+(?:number|no\.?))?|(?:අකවුන්ට්|එකවුන්ට්)(?:\s+නම්බර්)?|ගිණුම්\s+අංකය|கணக்கு(?:\s+எண்)?/giu;
const correction = /\b(?:sorry|actually|correction|i mean|no)\b|නෑ|නැහැ|සොරි|இல்லை|மன்னிக்கவும்/giu;
const nextField = /\b(?:NIC|phone|email|LKR|Rs|balance|payment)\b|රුපියල්|ඊමේල්|இருப்பு|ரூபாய்/iu;
const singleDigits = {
  zero: "0", oh: "0", one: "1", two: "2", three: "3", four: "4", five: "5", six: "6", seven: "7", eight: "8", nine: "9",
  பூஜ்ஜியம்: "0", சுழியம்: "0", ஒன்று: "1", இரண்டு: "2", மூன்று: "3", நான்கு: "4", ஐந்து: "5",
  ஆறு: "6", ஏழு: "7", எட்டு: "8", ஒன்பது: "9",
};

const lines = {
  si: {
    ask: "කරුණාකර demo ගිණුම් අංකය ඉලක්කම් වශයෙන් කියන්න හෝ ටයිප් කරන්න.",
    confirm: (digits) => `මට ඇසුණු ගිණුම් අංකය ${digits}. අංකය පරීක්ෂා කර demo තහවුරු කිරීමේ කේතය ඇතුළත් කරන්න.`,
    wrong: "ගිණුම් අංකය සහ demo කේතය ගැළපුණේ නැහැ. අංකය නැවත පරීක්ෂා කරන්න.",
    balance: (amount) => `ඔබගේ demo ගිණුමේ පවතින ශේෂය රුපියල් ${amount} යි.`,
    dispute: ({ amount, reference }) => `රුපියල් ${amount} ක ගෙවීම ගැන විමර්ශනය තවම සිදුවෙනවා. demo යොමු අංකය ${reference}.`,
    noDispute: "මෙම demo ගිණුමට විවෘත ගෙවීම් පැමිණිල්ලක් නැහැ.",
    hours: "මෙම demo ශාඛාව සතියේ දිනවල උදේ නවයේ සිට සවස තුන දක්වා විවෘතයි.",
    lost_card: "කාඩ්පත නැති වී ඇත්නම් බැංකුවේ නිල කාඩ් සේවාව වහාම අමතන්න. මෙම demo එකෙන් කාඩ්පත අවහිර කරන්නේ නැහැ.",
    help: "මට demo ගිණුම් ශේෂය, ගෙවීම් පැමිණිල්ලක තත්ත්වය හෝ ශාඛා වේලාවන් පරීක්ෂා කරන්න පුළුවන්. ඔබට අවශ්‍ය මොනවාද?",
    retry: "නැවත ආරම්භ කර demo ගිණුම් අංකය දෙන්න.",
  },
  ta: {
    ask: "தயவுசெய்து மாதிரிக் கணக்கு எண்ணை இலக்கங்களாகச் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.",
    confirm: (digits) => `நான் கேட்ட கணக்கு எண் ${digits}. எண்ணைச் சரிபார்த்து மாதிரி உறுதிப்படுத்தல் குறியீட்டை உள்ளிடுங்கள்.`,
    wrong: "கணக்கு எண்ணும் மாதிரிக் குறியீடும் பொருந்தவில்லை. எண்ணை மீண்டும் சரிபாருங்கள்.",
    balance: (amount) => `உங்கள் மாதிரிக் கணக்கின் கிடைக்கும் இருப்பு ${amount} இலங்கை ரூபாய்.`,
    dispute: ({ amount, reference }) => `${amount} ரூபாய் செலுத்திய புகார் இன்னும் பரிசீலனையில் உள்ளது. மாதிரிக் குறிப்பு எண் ${reference}.`,
    noDispute: "இந்த மாதிரிக் கணக்கில் நிலுவையில் பணம் செலுத்தல் புகார் எதுவும் இல்லை.",
    hours: "இந்த மாதிரி வங்கிக் கிளை வார நாட்களில் காலை ஒன்பது மணி முதல் பிற்பகல் மூன்று மணி வரை திறந்திருக்கும்.",
    lost_card: "அட்டை தொலைந்தால் வங்கியின் அதிகாரப்பூர்வ அட்டைச் சேவையை உடனடியாக அழையுங்கள். இந்த மாதிரி உரையாடல் அட்டையை முடக்காது.",
    help: "மாதிரிக் கணக்கு இருப்பு, பணம் செலுத்திய புகாரின் நிலை அல்லது கிளை நேரம் பற்றி கேட்கலாம். என்ன உதவி வேண்டும்?",
    retry: "மீண்டும் தொடங்கி மாதிரிக் கணக்கு எண்ணைச் சொல்லுங்கள்.",
  },
  en: {
    ask: "Please say the demo account number digit by digit, or type it.",
    confirm: (digits) => `I heard account ${digits}. Check the number and enter the demo verification code.`,
    wrong: "The account and demo code did not match. Check the digits and try again.",
    balance: (amount) => `The available balance for your demo account is ${amount} Sri Lankan rupees.`,
    dispute: ({ amount, reference }) => `The payment dispute for ${amount} Sri Lankan rupees is under review. Your demo reference is ${reference}.`,
    noDispute: "This demo account has no open payment dispute.",
    hours: "This demo branch is open weekdays from nine in the morning to three in the afternoon.",
    lost_card: "If your card is lost, call your bank’s official card service immediately. This demo cannot block a card.",
    help: "I can check a demo balance, payment dispute status, or branch hours. Which would you like?",
    retry: "Start again and provide the demo account number.",
  },
};

function accountGroup(text) {
  // Consume a number run after the account label and stop at the first non-number word.
  const phrase = text.replace(/^[\s,.:;!…—–-]+/u, "").replace(/^(?:is\b|it['’]s\b|එක\s|එය\s|எண்\s)\s*/iu, "");
  const tokens = (phrase.toLowerCase().match(/\d+|[\p{L}\p{M}]+/gu) || [])
    .map((word) => Object.hasOwn(singleDigits, word) ? singleDigits[word] : word);
  let parsed = null;
  for (let end = 1; end <= Math.min(tokens.length, 26); end++) {
    const digits = readDictatedDigits(tokens.slice(0, end).join(" "));
    if (digits?.length > 10) return null;
    if (digits?.length === 10) parsed = digits;
  }
  return parsed;
}

function readAccount(text, expectingAccount = false) {
  const labels = [...text.matchAll(accountLabel)];
  if (!labels.length && !expectingAccount) return null;
  const start = labels.length ? labels.at(-1).index + labels.at(-1)[0].length : 0;
  const phrase = text.slice(start).split(nextField)[0].replace(/^\s*(?:එක|எண்)\s*/u, "");
  const revisions = [...phrase.matchAll(correction)];
  if (revisions.length) {
    const last = revisions.at(-1);
    // A correction replaces the value. If its digits are incomplete, ask again.
    return accountGroup(phrase.slice(last.index + last[0].length));
  }
  return accountGroup(phrase);
}

function classifyRules(text) {
  if (/\b(?:transfer|withdraw|refund|send money)\b|මුදල්\s+මාරු|பணம்\s+அனுப்ப/iu.test(text)) return "help";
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

function finishAction(action, entry, dictionary) {
  if (action === "balance") {
    return { reply: dictionary.balance(entry.balance.toLocaleString("en-LK")),
      tool: { name: "get_balance", status: "Completed", result: `Available balance · LKR ${entry.balance.toLocaleString("en-LK")}` } };
  }
  const dispute = entry.dispute;
  return { reply: dispute ? dictionary.dispute({ ...dispute, amount: dispute.amount.toLocaleString("en-LK") }) : dictionary.noDispute,
    tool: { name: "get_dispute_status", status: "Completed", result: dispute ? `${dispute.reference} · Under review` : "No open dispute" } };
}

function route({ text, intent, state, language, code }) {
  const dictionary = lines[language];
  if (code !== undefined) {
    if (!state.pending || !state.account) return { state, reply: dictionary.retry };
    const customer = customers[state.account];
    if (!customer || customer.code !== code) {
      return { state, confirmation: state.account, reply: dictionary.wrong, tool: { name: "verify_demo_customer", status: "Blocked", result: "The account and code did not match." } };
    }
    return { ...finishAction(state.pending, customer, dictionary), state: { verified: state.account },
      verified: state.account, intent: state.pending };
  }

  const account = readAccount(text, Boolean(state.pending));
  if (state.pending && intent === "help") intent = state.pending;
  const nic = intent === "dispute" ? resolveSpokenNic(text) : null;
  const fields = { account, ...(intent === "dispute" ? { amount: readAmount(text), nic, possibleNic: nic ? null : inferLegacyNic(text, true) } : {}) };
  if (intent === "hours") return { state, intent, fields,
    reply: dictionary.hours, tool: { name: "get_branch_hours", status: "Completed", result: "Weekdays · 09:00–15:00" } };
  if (intent === "lost_card" || intent === "help") return { state, intent, fields, reply: dictionary[intent] };
  if (state.verified && (account === state.verified || (!account && ![...text.matchAll(accountLabel)].length))) {
    return { ...finishAction(intent, customers[state.verified], dictionary), state, intent, fields, verified: state.verified };
  }
  const tool = { name: intent === "balance" ? "get_balance" : "get_dispute_status",
    status: "Waiting for verification", result: account ? "Confirm the spoken account and enter the demo code." : "A complete account number is required." };
  if (!account) return { state: { pending: intent }, intent, fields, reply: dictionary.ask, tool };
  return { state: { pending: intent, account }, intent, fields, confirmation: account, reply: dictionary.confirm([...account].join(" ")), tool };
}

module.exports = { actions, lines, classifyRules, route, readAccount };
