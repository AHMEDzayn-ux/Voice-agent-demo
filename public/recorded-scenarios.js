"use strict";

(() => {
  const groups = {
    urban_fast: { label: "Fast urban speech", originalLabel: "Original", original: "urban-fast-original.mp4", prefix: "urban-fast" },
    southern_accent: { label: "Southern Sinhala accent", originalLabel: "Clean recording", original: "southern-accent.wav", prefix: "southern-accent" },
    upcountry_accent: { label: "Upcountry Sinhala", originalLabel: "Clean recording", original: "upcountry-clean.wav", prefix: "upcountry" },
  };
  const recordings = Object.entries(groups).flatMap(([scenario, group]) => [
    [scenario === "urban_fast" ? "original" : "clean", group.originalLabel, group.original],
    ["phone_clean", "Telephone (G.711 A-law)", `${group.prefix}-phone-clean.wav`],
    ["phone_fan", "Telephone + fan noise", `${group.prefix}-phone-fan.wav`],
    ["phone_office", "Telephone + office noise", `${group.prefix}-phone-office.wav`],
  ].map(([condition, label, filename]) => ({
    id: `${scenario}/${condition}`, scenario, condition, conditionLabel: label,
    label: `${group.label} · ${label}`, audio: `assets/${filename}`,
  })));
  window.RecordedScenarios = { groups, recordings };
})();
