import type { GateResult, Intake } from "@dp/contracts";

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
 */
export function checkEligibility(intake: Intake): GateResult {
  // Acute onset is the priority divert: sudden change over days/weeks suggests
  // delirium / an acute treatable cause, not dementia. Wins over everything else.
  if (intake.acuteOnset) {
    return {
      status: "DIVERT",
      reason: "acute_onset",
      message:
        "A change that comes on quickly is worth getting checked soon, since it can have causes a doctor can treat. Please contact a healthcare provider rather than relying on this check-in.",
    };
  }

  // Test-language fluency: a non-fluent test is invalid. Offer a localized version.
  if (intake.lowLanguageFluency) {
    return {
      status: "BLOCK",
      reason: "low_language_fluency",
      message:
        "This check-in needs to be taken in a language you're fully comfortable with, so the result reflects your thinking and not the language. A localized version is the better fit.",
    };
  }

  // Uncorrected severe sensory deficit that prevents completing the tasks —
  // otherwise the score reflects the impairment, not cognition. Accommodate or divert.
  if (intake.sensoryBlock) {
    return {
      status: "BLOCK",
      reason: "sensory_block",
      message:
        "Some of these tasks need to be seen or heard clearly to give a fair result. An accessible version (for example, an audio alternative) is the right way to take this.",
    };
  }

  // Age floor: prevalence below 55 is so low that no test result is defensible.
  // Single exception (spec §3): a younger user with an informant reporting real
  // change AND a functional decline raises the prior enough to proceed.
  if (intake.ageBand === null) {
    const informantConcern = intake.informant === "inf_concern";
    const functionalChange = intake.functional !== "func_none";
    const exceptionApplies = informantConcern && functionalChange;
    if (!exceptionApplies) {
      return {
        status: "BLOCK",
        reason: "age_below_floor",
        message:
          "This check-in is designed for people a bit older, where it can tell you something useful. It isn't the right tool at your age right now — if you're noticing changes, the best step is to mention them to your doctor.",
      };
    }
  }

  return { status: "PASS" };
}
