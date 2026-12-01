"use strict";

(() => {
  const expected = Object.freeze({
    code_switch: "internet_uses",
    urban_fast: "payment_dispute",
    southern_accent: "internet_outage_technician",
    pause_and_talk: "public_healthcare_preferences",
    upcountry_accent: "prescription_delivery",
  });
  const labels = Object.freeze({
    internet_uses: "Explain why they use the internet",
    payment_dispute: "Dispute a card payment that was debited but did not reach the merchant",
    internet_outage_technician: "Report an internet outage and request a technician",
    public_healthcare_preferences: "Explain when they use public hospitals",
    prescription_delivery: "Confirm a prescription and request medication delivery",
    unclear: "No clear intent",
  });
  const slots = {
    internet_uses: {
      news_research: "Uses the internet for news or research (boolean)",
      keep_in_touch: "Keeps in touch with other people (boolean)",
      email_social: "Uses email or social media (boolean)",
      promote_business: "Promotes their business (boolean)",
      take_orders: "Takes business orders (boolean)",
    },
    payment_dispute: {
      debited_merchant_missing: "Account debited but merchant did not receive the payment (boolean)",
      amount_lkr: "Payment amount in LKR as digits, with decimal point only if needed",
      payment_time: "Payment time in 24-hour HH:MM",
      nic: "Final full NIC, with any spoken correction applied. If only a suffix is corrected, replace the same number of trailing characters in the earlier valid NIC",
      nic_suffix: "Only the explicitly corrected NIC ending, even if earlier digits were lost. Use null if no ending correction was spoken",
      email: "Full email address including explicitly spoken dots, digits, and domain. Use null if any character or part is unclear",
      needs_resolution_today: "Caller wants resolution today (boolean)",
    },
    internet_outage_technician: {
      red_router_light: "Red router light (boolean)",
      account: "Account number as digits, retaining leading zeros",
      corrected_visit_time: "Final requested visit time in 24-hour HH:MM, applying any spoken correction",
      old_road_matara_bridge: "Matara Old Road near the bridge (boolean)",
      prior_complaint: "Previous complaint already submitted (boolean)",
    },
    public_healthcare_preferences: {
      avoids_minor: "Avoids public hospitals for minor illness (boolean)",
      congestion: "Crowding or congestion is a reason (boolean)",
      work_schedule: "Work or inconvenient hours is a reason (boolean)",
      uses_serious: "Uses public hospitals for serious conditions or emergencies (boolean)",
    },
    prescription_delivery: {
      clinic: "Name of the stated clinic or locality, in English transliteration",
      medication: "What the tablets treat, in plain English",
      prescription_channel: "Channel used to send the prescription, in English",
      prescription_sent: "Relative day and time of day the prescription was sent, in English",
      confirmation_missing: "Caller reports receiving no confirmation (boolean)",
      nic: "Final full NIC, replacing any earlier value the caller explicitly corrected",
      phone: "Full phone number as digits, retaining leading zero",
      delivery_day: "Requested day relative to the call, in English",
      delivery_before: "Requested delivery deadline in 24-hour HH:MM when the caller asks for delivery before that time",
      delivery_destination: "Requested destination type, in English",
      address_landmark: "City and delivery landmark, in English transliteration",
    },
  };
  function normalizeSlot(key, value) {
    if (typeof value === "boolean") return value;
    if (typeof value !== "string" || !value.trim()) return null;
    const text = value.trim().toLowerCase();
    if (key === "nic" || key === "nic_suffix") return text.replace(/[\s-]/g, "").toUpperCase();
    if (key === "account" || key === "phone") return text.replace(/[\s()-]/g, "");
    if (key === "amount_lkr") return text.replace(/[,\s]/g, "").replace(/\.0+$/, "");
    if (["payment_time", "corrected_visit_time", "delivery_before"].includes(key)) {
      return text.replace(".", ":").replace(/^(\d):/, "0$1:");
    }
    if (key === "email") return text;
    if (key === "clinic") return text.replace(/\s+clinic$/, "").replace(/^peraaden(iya|ya)$/, "peradeniya");
    if (key === "medication" && /^(?:high )?blood[ _]pressure(?: tablets?| medication)?$|^hypertension$/.test(text)) return "blood_pressure";
    if (key === "delivery_destination" && /\bhome\b/.test(text)) return "home";
    if (key === "address_landmark" && /\bkandy\b/.test(text) && /gatamb[ea]/.test(text) && /\btemple\b/.test(text)) return "kandy_gatambe_temple";
    return text.replace(/\s+/g, "_");
  }

  const taxonomy = { expected, labels, slots, normalizeSlot };
  if (typeof module === "object" && module.exports) module.exports = taxonomy;
  else window.IntentLabels = taxonomy;
})();
