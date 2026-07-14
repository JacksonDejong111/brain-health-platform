import type { GateResult, Intake } from "@dp/contracts";
import { getEligibilityCopy, type EligibilityGateReason } from "@dp/config";

/**
 * Hard eligibility gates (scoring spec §3). Evaluated FIRST, before any scoring.
 * A failed gate either BLOCKs (the cognitive test would be invalid / screening
 * isn't indicated) or DIVERTs (the situation needs a different, often urgent,
 * pathway). These are not scored.
 *
 * The PHQ-2 mood screen is deliberately NOT a gate here — a positive screen is a
 * confound FLAG (carried through scoring as `moodFlag`) that routes the user to
 * care regardless of the cognitive result, with explicit "depression may affect
 * results" framing. It never blocks the test.
 *
 * The patient-facing gate copy lives in versioned config (`eligibility-copy.v0_1.json`,
 * audit M19), keyed by reason — the engine decides the reason deterministically and
 * looks the localized string up. Copy is a PLACEHOLDER pending clinical sign-off.
 */
function gateMessage(reason: EligibilityGateReason, locale: string): string | undefined {
  const copy = getEligibilityCopy();
  return copy.messages[locale]?.[reason] ?? copy.messages.en?.[reason];
}

export function checkEligibility(intake: Intake, locale = "en"): GateResult {
  const fail = (reason: EligibilityGateReason, status: "BLOCK" | "DIVERT"): GateResult => ({
    status,
    reason,
    message: gateMessage(reason, locale),
  });

  // Acute onset is the priority divert: sudden change over days/weeks suggests
  // delirium / an acute treatable cause, not dementia. Wins over everything else.
  if (intake.acuteOnset) return fail("acute_onset", "DIVERT");

  // Test-language fluency: a non-fluent test is invalid. Offer a localized version.
  if (intake.lowLanguageFluency) return fail("low_language_fluency", "BLOCK");

  // Uncorrected severe sensory deficit that prevents completing the tasks —
  // otherwise the score reflects the impairment, not cognition. Accommodate or divert.
  if (intake.sensoryBlock) return fail("sensory_block", "BLOCK");

  // Age floor: prevalence below 55 is so low that no test result is defensible.
  // Single exception (spec §3): a younger user with an informant reporting real
  // change AND a functional decline raises the prior enough to proceed.
  if (intake.ageBand === null) {
    const informantConcern = intake.informant === "inf_concern";
    const functionalChange = intake.functional !== "func_none";
    const exceptionApplies = informantConcern && functionalChange;
    if (!exceptionApplies) return fail("age_below_floor", "BLOCK");
  }

  return { status: "PASS" };
}
