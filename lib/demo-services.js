"use strict";

const serviceAccount = "0045889210";
const clinicNic = "196523401198";
const clinicPhone = "0714589920";
const visit = { kind: "technician", time: "10:30", reference: "NET-DEMO-217" };
const delivery = { kind: "prescription", time: "10:15", reference: "RX-DEMO-108" };

const copy = {
  en: {
    askNic: "Please say the complete demo NIC or enter it as text.",
    confirmNic: (id) => `I heard demo NIC ${id}. If it’s correct, say or type the four-digit demo code.`,
    wrongNic: "The demo NIC and code did not match. Check the identifier and try again.",
    visit: (time) => `The demo outage ticket is open. I can offer a technician tomorrow at ${time}. Shall I confirm it?`,
    differentVisit: (time) => `The requested time is unavailable. I can offer a demo technician tomorrow at ${time}. Shall I confirm it?`,
    askVisit: "The demo outage ticket is open. What time tomorrow should the technician come?",
    noVisit: "This demo account has no open outage ticket.",
    delivery: (time) => `The clinic’s demo record shows the prescription was received. Delivery is available tomorrow at ${time}. Shall I confirm it?`,
    late: (time) => `The demo prescription was received. The first delivery window is tomorrow at ${time}, which is outside the requested deadline.`,
    askDeadline: "The demo prescription was received. What time tomorrow do you need the delivery by?",
    askPhone: "The demo prescription was received. Please repeat the callback number digit by digit so I can check it.",
    booked: (time, id) => `Confirmed in this demo session for tomorrow at ${time}. Your demo reference is ${id}.`,
    noOffer: "There is no open demo slot offer to confirm.",
  },
  si: {
    askNic: "කරුණාකර සම්පූර්ණ demo NIC අංකය කියන්න හෝ ටයිප් කරන්න.",
    confirmNic: (id) => `මට ඇසුණු demo NIC අංකය ${id}. අංකය හරි නම් demo කේතයේ ඉලක්කම් හතර කියන්න හෝ ටයිප් කරන්න.`,
    wrongNic: "Demo NIC අංකය සහ කේතය ගැළපුණේ නැහැ. අංකය නැවත පරීක්ෂා කරන්න.",
    visit: (time) => `Demo අන්තර්ජාල පැමිණිල්ල තවම විවෘතයි. හෙට ${time} ට කාර්මික නිලධාරියෙකු එවන්න පුළුවන්. එම වේලාව තහවුරු කරන්න.`,
    differentVisit: (time) => `ඔබ ඉල්ලූ වේලාව ලබා දෙන්න බැහැ. හෙට ${time} ට demo කාර්මික නිලධාරියෙකු එවන්න පුළුවන්.`,
    askVisit: "Demo අන්තර්ජාල පැමිණිල්ල තවම විවෘතයි. හෙට කාර්මික නිලධාරියා එන්න ඕනේ කීයටද?",
    noVisit: "මෙම demo ගිණුමට විවෘත අන්තර්ජාල පැමිණිල්ලක් නැහැ.",
    delivery: (time) => `Demo සායන වාර්තාව අනුව බෙහෙත් වට්ටෝරුව ලැබී තිබෙනවා. හෙට ${time} ට ගෙදරට බෙදාහැරීම ලබා ගන්න පුළුවන්. එම වේලාව තහවුරු කරන්න.`,
    late: (time) => `Demo බෙහෙත් වට්ටෝරුව ලැබී තිබෙනවා. පළමු බෙදාහැරීමේ වේලාව හෙට ${time} යි. එය ඔබ ඉල්ලූ වේලාවට පසුවයි.`,
    askDeadline: "Demo බෙහෙත් වට්ටෝරුව ලැබී තිබෙනවා. හෙට කීයට කලින් බෙදාහැරීම අවශ්‍යද?",
    askPhone: "Demo බෙහෙත් වට්ටෝරුව ලැබී තිබෙනවා. කරුණාකර දුරකථන අංකය ඉලක්කමෙන් ඉලක්කමට නැවත කියන්න.",
    booked: (time, id) => `හෙට ${time} ට මෙම demo සැසිය තුළ වෙන් කිරීම තහවුරු කළා. යොමු අංකය ${id}.`,
    noOffer: "තහවුරු කරන්න demo වේලාවක් නැහැ.",
  },
  ta: {
    askNic: "முழு மாதிரி அடையாள அட்டை எண்ணைச் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.",
    confirmNic: (id) => `நான் கேட்ட மாதிரி அடையாள எண் ${id}. எண் சரியாக இருந்தால் நான்கு இலக்க மாதிரிக் குறியீட்டைச் சொல்லுங்கள் அல்லது தட்டச்சு செய்யுங்கள்.`,
    wrongNic: "மாதிரி அடையாள எண்ணும் குறியீடும் பொருந்தவில்லை. எண்ணை மீண்டும் சரிபாருங்கள்.",
    visit: (time) => `மாதிரி இணையப் புகார் திறந்துள்ளது. நாளை ${time} மணிக்கு தொழில்நுட்ப உதவியை ஏற்பாடு செய்யலாம். நேரத்தை உறுதி செய்யுங்கள்.`,
    differentVisit: (time) => `நீங்கள் கேட்ட நேரம் கிடைக்கவில்லை. நாளை ${time} மணிக்கு மாதிரி தொழில்நுட்ப உதவி கிடைக்கும்.`,
    askVisit: "மாதிரி இணையப் புகார் திறந்துள்ளது. நாளை தொழில்நுட்பப் பணியாளர் எத்தனை மணிக்கு வர வேண்டும்?",
    noVisit: "இந்த மாதிரிக் கணக்கில் திறந்த இணையப் புகார் இல்லை.",
    delivery: (time) => `மாதிரி மருத்துவப் பதிவில் மருந்துச் சீட்டு கிடைத்துள்ளது. நாளை ${time} மணிக்கு விநியோகம் கிடைக்கும். நேரத்தை உறுதி செய்யுங்கள்.`,
    late: (time) => `மாதிரி மருந்துச் சீட்டு கிடைத்துள்ளது. முதல் விநியோக நேரம் நாளை ${time}. அது நீங்கள் கேட்ட நேரத்திற்குப் பிறகு.`,
    askDeadline: "மாதிரி மருந்துச் சீட்டு கிடைத்துள்ளது. நாளை எத்தனை மணிக்குள் விநியோகம் தேவை?",
    askPhone: "மாதிரி மருந்துச் சீட்டு கிடைத்துள்ளது. தொலைபேசி எண்ணை ஒவ்வொரு இலக்கமாக மீண்டும் சொல்லுங்கள்.",
    booked: (time, id) => `நாளை ${time} மணி இந்த மாதிரி அமர்வில் உறுதிசெய்யப்பட்டது. குறிப்பு எண் ${id}.`,
    noOffer: "உறுதிசெய்ய மாதிரி நேரம் எதுவும் இல்லை.",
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
