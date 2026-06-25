import { describe, expect, it } from "vitest";
import { decideTriage } from "../src/index.js";
import type { Tier } from "@dp/contracts";

const base = { lowConfidence: false, moodFlag: false } as const;

describe("decideTriage — deterministic routing contract (Brief v2)", () => {
  it("Tier 0: reassure + monitor, no escalation, expensive diagnostics deferred (the over-testing-avoidance win)", () => {
    const d = decideTriage({ ...base, tier: 0 });
    expect(d.action).toBe("reassure_and_monitor");
    expect(d.routeToClinician).toBe(false);
    expect(d.monitor).toBe(true);
    expect(d.encourage).toHaveLength(0); // worried-well: not sent for workup
    expect(d.deferForNow.map((p) => p.key)).toContain("mri"); // expensive imaging is "not yet"
    expect(d.deferralFraming).toBe("not_yet_monitor_first");
    expect(d.result?.heading).toBeTruthy();
  });

  it("Tier 1: encourages cheap first-line (bloodwork + PCP), defers expensive imaging, no urgent clinician", () => {
    const d = decideTriage({ ...base, tier: 1 });
    expect(d.action).toBe("primary_care_first_line");
    expect(d.encourage.map((p) => p.key)).toEqual(
      expect.arrayContaining(["basic_bloodwork", "p_tau217", "primary_care_visit"]),
    );
    expect(d.encourage.map((p) => p.key)).not.toContain("mri");
    expect(d.deferForNow.length).toBeGreaterThan(0);
    expect(d.routeToClinician).toBe(false);
  });

  it("Tier 2: cheap first-line encouraged AND routed to a clinician evaluation", () => {
    const d = decideTriage({ ...base, tier: 2 });
    expect(d.action).toBe("primary_care_first_line");
    expect(d.routeToClinician).toBe(true);
    expect(d.encourage.length).toBeGreaterThan(0);
    expect(d.deferForNow.length).toBeGreaterThan(0); // still defer expensive imaging at tier 2
  });

  it("Tier 3: fast-track to a clinician and DO NOT defer — necessary evaluation is never withheld", () => {
    const d = decideTriage({ ...base, tier: 3 });
    expect(d.action).toBe("fast_track_clinician");
    expect(d.routeToClinician).toBe(true);
    expect(d.deferForNow).toHaveLength(0); // clinician adjudicates expensive diagnostics
    expect(d.deferralFraming).toBeNull();
    expect(d.distressMicroCopy).toBeTruthy(); // steadying line available at Tier 3
  });

  it("a positive mood screen adds a primary-care conversation and routes to care, even at a low tier", () => {
    const d = decideTriage({ ...base, tier: 1, moodFlag: true });
    expect(d.encourage.map((p) => p.key)).toContain("primary_care_visit");
    expect(d.routeToClinician).toBe(true); // depression is treatable — route regardless of tier
  });

  it("a sudden-onset gate diverts urgently regardless of any tier", () => {
    const d = decideTriage({
      ...base,
      gate: { status: "DIVERT", reason: "acute_onset", message: "Please contact a healthcare provider…" },
    });
    expect(d.action).toBe("divert_urgent");
    expect(d.tier).toBeNull();
    expect(d.routeToClinician).toBe(true);
    expect(d.gateMessage).toContain("healthcare provider");
  });

  it("a blocking gate surfaces its guidance without a clinician fast-track", () => {
    const d = decideTriage({
      ...base,
      gate: { status: "BLOCK", reason: "age_below_floor", message: "This check-in is designed for people a bit older…" },
    });
    expect(d.action).toBe("gate_blocked");
    expect(d.routeToClinician).toBe(false);
    expect(d.gateMessage).toBeTruthy();
  });

  describe("safety invariants across every scored tier", () => {
    for (const tier of [0, 1, 2, 3] as const) {
      it(`Tier ${tier} never ends at 'no care': it monitors or routes to a clinician`, () => {
        const d = decideTriage({ ...base, tier: tier as Tier });
        expect(d.monitor || d.routeToClinician).toBe(true);
      });
      it(`Tier ${tier} never lists an expensive diagnostic as something to 'encourage'`, () => {
        const d = decideTriage({ ...base, tier: tier as Tier });
        const encouraged = d.encourage.map((p) => p.key);
        expect(encouraged).not.toContain("mri");
        expect(encouraged).not.toContain("lumbar_puncture");
      });
    }

    it("encourages cheap first-line care for everyone with genuine signal (tier >= 1)", () => {
      for (const tier of [1, 2, 3] as const) {
        expect(decideTriage({ ...base, tier }).encourage.length).toBeGreaterThan(0);
      }
    });
  });
});
