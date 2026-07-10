import { describe, expect, it } from "vitest";
import { insightDiscrepancy } from "../src/index.js";

// Self-vs-informant awareness discrepancy (project brief v3). The signal that catches the person who
// does not report their own cognitive decline: the informant is concerned but the patient is not.
// SURFACED to the clinician; NOT fused into the tier yet (placeholder LRs OFF pending calibration).
describe("self-vs-informant awareness discrepancy (brief v3)", () => {
  it("is not computable (direction null) when no informant has been assessed", () => {
    // The clinic self-screen has no informant until the clinician records the AD8.
    const d = insightDiscrepancy("scd_none", null);
    expect(d.informant).toBeNull();
    expect(d.direction).toBeNull();
    expect(d.reducedInsight).toBe(false);
  });

  it("flags reduced insight when the informant is concerned but the patient reports none", () => {
    const d = insightDiscrepancy("scd_none", "inf_concern");
    expect(d.direction).toBe("informant_exceeds_self");
    expect(d.reducedInsight).toBe(true);
  });

  it("still flags reduced insight when the patient only minimizes (mild) vs an alarmed informant", () => {
    const d = insightDiscrepancy("scd_mild", "inf_concern");
    expect(d.direction).toBe("informant_exceeds_self");
    expect(d.reducedInsight).toBe(true);
  });

  it("does NOT flag reduced insight when both agree there is a problem (concordant)", () => {
    const d = insightDiscrepancy("scd_definite", "inf_concern");
    expect(d.direction).toBe("concordant");
    expect(d.reducedInsight).toBe(false);
  });

  it("requires clear informant concern, not just any gap (inf_low is too weak)", () => {
    const d = insightDiscrepancy("scd_none", "inf_low");
    expect(d.direction).toBe("informant_exceeds_self"); // there IS a gap...
    expect(d.reducedInsight).toBe(false); // ...but inf_low is not "clearly concerned"
  });

  it("reads the worried-well direction when the patient out-worries the informant", () => {
    const d = insightDiscrepancy("scd_definite", "inf_none");
    expect(d.direction).toBe("self_exceeds_informant");
    expect(d.reducedInsight).toBe(false);
  });

  it("is concordant when neither reports concern", () => {
    const d = insightDiscrepancy("scd_none", "inf_none");
    expect(d.direction).toBe("concordant");
    expect(d.reducedInsight).toBe(false);
  });
});
