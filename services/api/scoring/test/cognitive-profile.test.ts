import { describe, it, expect } from "vitest";
import { computeCognitiveProfile } from "../src/cognitive-profile.js";

/**
 * Cognitive-profile read (clinician-only decision support): a coarse cortical-amnestic vs subcortical/
 * dysexecutive LEAN from the per-domain impairment z-scores. Inputs are oriented so higher = worse.
 * Never a diagnosis/subtype/stage — these tests lock the SHAPE math + the honest guardrails (missing
 * omitted, lean null without both poles, confidence never 'high').
 */
describe("computeCognitiveProfile — the profile SHAPE read", () => {
  it("an amnestic profile (memory+naming worst, speed+executive preserved) leans cortical-amnestic", () => {
    const p = computeCognitiveProfile({ memory: 2.1, naming: 1.6, fluency: 0.9, speed: 0.4, executive: 0.5 });
    expect(p.lean).not.toBeNull();
    expect(p.lean!.label).toBe("amnestic");
    expect(p.lean!.score).toBeGreaterThan(0); // amnestic mean > dysexecutive mean
    expect(p.lean!.position).toBeLessThan(0.5); // amnestic pole is the LEFT of the track
    // the amnestic-pole domains carry the worse impairment
    expect(p.lean!.amnesticMean).toBeGreaterThan(p.lean!.dysexecutiveMean);
  });

  it("a dysexecutive profile (slowed speed+executive, memory relatively spared) leans subcortical/dysexecutive", () => {
    const p = computeCognitiveProfile({ memory: 0.5, speed: 2.0, executive: 1.9 });
    expect(p.lean!.label).toBe("dysexecutive");
    expect(p.lean!.score).toBeLessThan(0);
    expect(p.lean!.position).toBeGreaterThan(0.5); // dysexecutive pole is the RIGHT of the track
  });

  it("a balanced profile is indeterminate and sits at the track midpoint", () => {
    const p = computeCognitiveProfile({ memory: 1.0, speed: 1.0 });
    expect(p.lean!.label).toBe("indeterminate");
    expect(p.lean!.score).toBe(0);
    expect(p.lean!.position).toBe(0.5);
  });

  it("assigns each domain to its pole and grades severity by impairment z", () => {
    const p = computeCognitiveProfile({ memory: 2.1, naming: 1.2, fluency: 0.4, speed: 0.5, executive: 1.8 });
    const by = Object.fromEntries(p.domains.map((d) => [d.key, d]));
    expect(by.memory!.pole).toBe("amnestic");
    expect(by.naming!.pole).toBe("amnestic");
    expect(by.speed!.pole).toBe("dysexecutive");
    expect(by.executive!.pole).toBe("dysexecutive");
    expect(by.fluency!.pole).toBe("nonspecific");
    expect(by.memory!.severity).toBe("marked"); // >= 1.75
    expect(by.naming!.severity).toBe("mild"); // 1.0..1.75
    expect(by.fluency!.severity).toBe("within"); // < 1.0
    expect(by.executive!.severity).toBe("marked");
  });

  it("omits an un-administered domain (never imputes)", () => {
    const p = computeCognitiveProfile({ memory: 1.5, speed: 1.0 }); // no naming/fluency/executive
    expect(p.domains.map((d) => d.key).sort()).toEqual(["memory", "speed"]);
    expect(p.domains.every((d) => typeof d.z === "number")).toBe(true);
  });

  it("returns no lean when a pole has no administered domain (never a bogus lean)", () => {
    const amnesticOnly = computeCognitiveProfile({ memory: 2.0, naming: 1.5 }); // no dysexecutive domain
    expect(amnesticOnly.lean).toBeNull();
    expect(amnesticOnly.domains).toHaveLength(2);
    const dysOnly = computeCognitiveProfile({ speed: 2.0 }); // no amnestic domain
    expect(dysOnly.lean).toBeNull();
  });

  it("keeps domains in the configured display order", () => {
    const p = computeCognitiveProfile({ executive: 1.0, memory: 1.0, speed: 1.0, fluency: 1.0, naming: 1.0 });
    expect(p.domains.map((d) => d.key)).toEqual(["memory", "naming", "fluency", "speed", "executive"]);
  });

  it("caps confidence at 'moderate' (a clear contrast + enough domains) — never 'high'", () => {
    const clear = computeCognitiveProfile({ memory: 3.0, naming: 2.5, fluency: 1.0, speed: 0.2, executive: 0.1 });
    expect(clear.lean!.confidence).toBe("moderate");
    // no input can ever produce "high"
    expect(["low", "moderate"]).toContain(clear.lean!.confidence);
  });

  it("uses 'low' confidence for a weak contrast or too few domains", () => {
    const weak = computeCognitiveProfile({ memory: 1.1, speed: 0.9 }); // tiny contrast, 2 domains
    expect(weak.lean!.confidence).toBe("low");
  });

  it("clamps the track position to [0,1] for an extreme contrast", () => {
    const extreme = computeCognitiveProfile({ memory: 6.0, naming: 6.0, speed: 0.0, executive: 0.0 });
    expect(extreme.lean!.position).toBeGreaterThanOrEqual(0);
    expect(extreme.lean!.position).toBeLessThanOrEqual(1);
    expect(extreme.lean!.position).toBe(0); // fully amnestic end
  });
});
