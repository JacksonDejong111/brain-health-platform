import type { Intake } from "@dp/contracts";

/** A neutral intake that passes every gate and contributes no risk multiplier. */
export function baseIntake(overrides: Partial<Intake> = {}): Intake {
  return {
    ageBand: "65-69",
    scd: "scd_none",
    informant: "inf_low",
    functional: "func_none",
    famhx: "famhx_no",
    cardiometabolic: [],
    hearing: "hearing_ok",
    educationYears: 12,
    acuteOnset: false,
    lowLanguageFluency: false,
    sensoryBlock: false,
    moodScreenPositive: false,
    ...overrides,
  };
}
