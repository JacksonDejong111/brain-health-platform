import en from "./strings.en.json" with { type: "json" };

export interface TierCopy {
  heading: string;
  body: string;
  nextStep: string;
}

export interface ResultStrings {
  locale: string;
  requiresClinicianSignoff: boolean;
  signoffStatus: "pending" | "approved";
  tiers: Record<"0" | "1" | "2" | "3", TierCopy>;
  appends: {
    noInformant: string;
    moodPositive: string;
    distress: string;
  };
  footer: string;
}

/** Localizable result-framing strings, keyed by locale (copy doc build note §7). */
const STRINGS: Record<string, ResultStrings> = {
  en: en as unknown as ResultStrings,
};

export function getStrings(locale = "en"): ResultStrings {
  return STRINGS[locale] ?? STRINGS.en!;
}
