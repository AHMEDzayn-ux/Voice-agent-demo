"use strict";

const serviceAccount = "0045889210";
const clinicNic = "196523401198";
const clinicPhone = "0714589920";
const visit = { kind: "technician", time: "10:30", reference: "NET-DEMO-217" };
const delivery = { kind: "prescription", time: "10:15", reference: "RX-DEMO-108" };

const copy = {
  en: {
    askNic: "Could you say the full NIC, one digit at a time?",
    askNicPrefix: (ending, count) => `I heard the ending ${ending}. What are the first ${count} digits?`,
    askNicWithEnding: (ending) => `I caught the ending ${ending}. Could you say the full NIC a little more slowly?`,
    askNicAgain: "I couldn’t make out the digits. Could you say the NIC a little more slowly?",
    retryNicPrefix: (count) => `I still need the first ${count} digits. Could you say just those, one at a time?`,
    offerAccountInstead: "I’m having trouble hearing the digits. Could we use your account number instead?",
    offerTypedNic: "I’m still having trouble hearing the digits. You can end the call and enter the NIC in the text box.",
    waitForNic: "I’ll need a number to pull up your record. We can continue when you have it ready.",
    confirmNic: (id) => `I heard NIC number ${id}. Is that right?`,
    wrongNic: "I couldn't find a record with that NIC. Could you say the full number again?",
    visit: (time) => `I found your outage report. A technician can come tomorrow at ${time}. Shall I book that?`,
    differentVisit: (time) => `That time is taken. I can send a technician tomorrow at ${time}. Does that work for you?`,
    askVisit: "I found your outage report. What time tomorrow would suit you for a technician visit?",
    noVisit: "I couldn't find an open outage report for this account.",
    delivery: (time) => `We received the prescription. We can deliver it tomorrow at ${time}. Does that work for you?`,
    late: (time) => `We received the prescription. Our earliest delivery is tomorrow at ${time}, after the time you asked for.`,
    askDeadline: "We received the prescription. What time do you need it delivered by tomorrow?",
    askPhone: "We received the prescription. Could you repeat the best number to reach you on?",
    booked: (time, id) => `You're booked for tomorrow at ${time}. Your reference number is ${id}.`,
    noOffer: "Which appointment did you want to confirm?",
  },
  si: {
    askNic: "සම්පූර්ණ NIC අංකය ඉලක්කමෙන් ඉලක්කමට කියන්න පුළුවන්ද?",
    askNicPrefix: (ending, count) => `අන්තිමට ${ending} කියලා ඇහුණා. මුල් ඉලක්කම් ${count} කියන්න පුළුවන්ද?`,
    askNicWithEnding: (ending) => `අන්තිමට ${ending} කියලා ඇහුණා. සම්පූර්ණ NIC අංකය ටිකක් හෙමින් කියන්න පුළුවන්ද?`,
    askNicAgain: "ඉලක්කම් ටික පැහැදිලිව ඇහුණේ නැහැ. NIC අංකය ටිකක් හෙමින් කියන්න පුළුවන්ද?",
    retryNicPrefix: (count) => `තව ඕනේ මුල් ඉලක්කම් ${count} විතරයි. ඒ ටික එකින් එක කියන්න පුළුවන්ද?`,
    offerAccountInstead: "ඉලක්කම් ටික හරියට ඇහෙන්නේ නැහැ. අපි ගිණුම් අංකය පාවිච්චි කරලා බලමුද?",
    offerTypedNic: "ඉලක්කම් ටික තාම හරියට ඇහෙන්නේ නැහැ. ඔයාට කෝල් එක නවත්තලා NIC අංකය ටයිප් කරන්න පුළුවන්.",
    waitForNic: "වාර්තාව බලන්න අංකය ඕනේ. අංකය ලෑස්ති වුණාම අපිට ඉදිරියට යන්න පුළුවන්.",
    confirmNic: (id) => `මට ඇහුණේ NIC අංකය ${id}. ඒක හරිද?`,
    wrongNic: "ඒ NIC අංකයට වාර්තාවක් හොයාගන්න බැරි වුණා. සම්පූර්ණ අංකය ආයෙත් කියන්න පුළුවන්ද?",
    visit: (time) => `ඔයාගේ පැමිණිල්ල හම්බ වුණා. හෙට ${time} ට කාර්මික නිලධාරියෙක් එවන්න පුළුවන්. ඒ වෙලාව වෙන් කරන්නද?`,
    differentVisit: (time) => `ඔයා ඉල්ලපු වෙලාවට එවන්න බැහැ. හෙට ${time} ට කාර්මික නිලධාරියෙක් එවන්න පුළුවන්. ඒ වෙලාව හොඳද?`,
    askVisit: "ඔයාගේ පැමිණිල්ල හම්බ වුණා. හෙට කාර්මික නිලධාරියා එන්න පහසු කීයටද?",
    noVisit: "මේ ගිණුමට දාපු අන්තර්ජාල පැමිණිල්ලක් හොයාගන්න බැරි වුණා.",
    delivery: (time) => `බෙහෙත් වට්ටෝරුව අපිට ලැබිලා තියෙනවා. හෙට ${time} ට ගෙදරට එවන්න පුළුවන්. ඒ වෙලාව හොඳද?`,
    late: (time) => `බෙහෙත් වට්ටෝරුව අපිට ලැබිලා තියෙනවා. ඉක්මනින්ම එවන්න පුළුවන් හෙට ${time} ට. ඒක ඔයා ඉල්ලපු වෙලාවට පස්සේ.`,
    askDeadline: "බෙහෙත් වට්ටෝරුව අපිට ලැබිලා තියෙනවා. හෙට කීයට කලින් බෙහෙත් එවන්න ඕනේද?",
    askPhone: "බෙහෙත් වට්ටෝරුව අපිට ලැබිලා තියෙනවා. කතා කරන්න පුළුවන් දුරකථන අංකය ආයෙත් කියන්න පුළුවන්ද?",
    booked: (time, id) => `හරි, හෙට ${time} ට වෙන් කළා. ඔයාගේ යොමු අංකය ${id}.`,
    noOffer: "ඔයාට තහවුරු කරන්න ඕනේ මොන වෙන් කිරීමද?",
  },
  ta: {
    askNic: "முழு அடையாள அட்டை எண்ணை ஒவ்வொரு இலக்கமாகச் சொல்ல முடியுமா?",
    askNicPrefix: (ending, count) => `கடைசியில் ${ending} என்று கேட்டது. முதல் ${count} இலக்கங்களைச் சொல்ல முடியுமா?`,
    askNicWithEnding: (ending) => `கடைசியில் ${ending} என்று கேட்டது. முழு அடையாள அட்டை எண்ணையும் சற்று மெதுவாகச் சொல்ல முடியுமா?`,
    askNicAgain: "இலக்கங்கள் தெளிவாகக் கேட்கவில்லை. அடையாள அட்டை எண்ணைச் சற்று மெதுவாகச் சொல்ல முடியுமா?",
    retryNicPrefix: (count) => `முதல் ${count} இலக்கங்கள் மட்டும் தேவை. அவற்றை ஒவ்வொன்றாகச் சொல்ல முடியுமா?`,
    offerAccountInstead: "இலக்கங்கள் தெளிவாகக் கேட்கவில்லை. உங்கள் கணக்கு எண்ணைப் பயன்படுத்தலாமா?",
    offerTypedNic: "இலக்கங்கள் இன்னும் தெளிவாகக் கேட்கவில்லை. அழைப்பை முடித்து அடையாள அட்டை எண்ணைத் தட்டச்சு செய்யலாம்.",
    waitForNic: "உங்கள் பதிவைப் பார்க்க அந்த எண் தேவை. எண் கிடைத்ததும் தொடரலாம்.",
    confirmNic: (id) => `நான் கேட்ட அடையாள அட்டை எண் ${id}. அது சரியா?`,
    wrongNic: "அந்த அடையாள அட்டை எண்ணில் பதிவு கிடைக்கவில்லை. முழு எண்ணையும் மீண்டும் சொல்ல முடியுமா?",
    visit: (time) => `உங்கள் இணையப் புகாரைக் கண்டுபிடித்துவிட்டேன். நாளை ${time} மணிக்கு தொழில்நுட்பப் பணியாளர் வர முடியும். அந்த நேரத்தைப் பதிவு செய்யலாமா?`,
    differentVisit: (time) => `நீங்கள் கேட்ட நேரம் கிடைக்கவில்லை. நாளை ${time} மணிக்கு தொழில்நுட்பப் பணியாளரை அனுப்பலாம். அந்த நேரம் உங்களுக்கு வசதியா?`,
    askVisit: "உங்கள் இணையப் புகாரைக் கண்டுபிடித்துவிட்டேன். நாளை தொழில்நுட்பப் பணியாளர் எத்தனை மணிக்கு வருவது உங்களுக்கு வசதி?",
    noVisit: "இந்தக் கணக்கில் நிலுவையிலுள்ள இணையப் புகார் எதுவும் கிடைக்கவில்லை.",
    delivery: (time) => `மருந்துச் சீட்டு எங்களுக்குக் கிடைத்துவிட்டது. நாளை ${time} மணிக்கு வீட்டுக்கு அனுப்பலாம். அந்த நேரம் உங்களுக்கு வசதியா?`,
    late: (time) => `மருந்துச் சீட்டு எங்களுக்குக் கிடைத்துவிட்டது. நாளை ${time} மணிக்குத்தான் முதலில் அனுப்ப முடியும். அது நீங்கள் கேட்ட நேரத்திற்குப் பிறகு.`,
    askDeadline: "மருந்துச் சீட்டு எங்களுக்குக் கிடைத்துவிட்டது. நாளை எத்தனை மணிக்குள் மருந்து தேவை?",
    askPhone: "மருந்துச் சீட்டு எங்களுக்குக் கிடைத்துவிட்டது. உங்களைத் தொடர்புகொள்ள வேண்டிய எண்ணை மீண்டும் சொல்ல முடியுமா?",
    booked: (time, id) => `சரி, நாளை ${time} மணிக்குப் பதிவு செய்துவிட்டேன். உங்கள் குறிப்பு எண் ${id}.`,
    noOffer: "எந்த நேரப் பதிவை உறுதிசெய்ய விரும்புகிறீர்கள்?",
  },
};

function serviceResult(intent, identifier, details, language) {
  const reply = copy[language];
  if (intent === "technician") {
    if (identifier !== serviceAccount) return { reply: reply.noVisit,
      tool: { name: "get_outage_ticket", status: "Completed", result: "No open outage ticket" } };
    if (!details.visitTime) return { reply: reply.askVisit,
      tool: { name: "get_outage_ticket", status: "Clarification needed", result: `${visit.reference} · Outage open · Requested visit time missing` } };
    const different = details.visitTime && details.visitTime !== visit.time;
    return { reply: different ? reply.differentVisit(visit.time) : reply.visit(visit.time), offer: visit,
      tool: { name: "get_outage_ticket", status: "Slot offered", result: `${visit.reference} · Outage open · Tomorrow ${visit.time}` +
        (different ? ` · Requested ${details.visitTime} unavailable` : "") } };
  }
  const prescription = `${delivery.reference} · Prescription received`;
  if (details.phone !== clinicPhone) return { reply: reply.askPhone,
    tool: { name: "get_prescription_delivery", status: "Clarification needed", result: `${prescription} · Callback number needs confirmation` } };
  if (!details.deadline) return { reply: reply.askDeadline,
    tool: { name: "get_prescription_delivery", status: "Clarification needed", result: `${prescription} · Delivery deadline missing` } };
  const late = delivery.time >= details.deadline;
  return { reply: late ? reply.late(delivery.time) : reply.delivery(delivery.time), offer: late ? null : delivery,
    tool: { name: "get_prescription_delivery", status: late ? "Deadline unavailable" : "Slot offered",
      result: `${prescription} · First delivery tomorrow ${delivery.time} · Callback number matches` } };
}

function confirmOffer(state, language) {
  const { offer, lastIntent, verified, verifiedKind } = state;
  const valid = (offer?.kind === visit.kind && verifiedKind === "account" && verified === serviceAccount)
    || (offer?.kind === delivery.kind && verifiedKind === "clinic_nic" && verified === clinicNic);
  if (!valid) return { state, reply: copy[language].noOffer };
  const reference = `${offer.reference}-CONF`;
  return { state: { verified, verifiedKind, lastIntent, details: state.details }, intent: offer.kind, verified, verifiedKind,
    reply: copy[language].booked(offer.time, reference),
    tool: { name: "confirm_demo_slot", status: "Confirmed in demo", result: `${reference} · Tomorrow ${offer.time}` } };
}

module.exports = { serviceCopy: copy, serviceResult, confirmOffer, clinicNic, clinicPhone };
