"use strict";

(() => {
  const expected = Object.freeze({
    code_switch: "internet_uses",
    urban_fast: "payment_dispute",
    southern_accent: "internet_outage_technician",
    pause_and_talk: "public_healthcare_preferences",
  });
  const labels = Object.freeze({
    internet_uses: "Explain why they use the internet",
    payment_dispute: "Dispute a card payment that was debited but did not reach the merchant",
    internet_outage_technician: "Report an internet outage and request a technician",
    public_healthcare_preferences: "Explain when they use public hospitals",
    unclear: "No clear intent",
  });
  const taxonomy = { expected, labels };
  if (typeof module === "object" && module.exports) module.exports = taxonomy;
  else window.IntentLabels = taxonomy;
})();
