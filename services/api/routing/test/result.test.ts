import { describe, expect, it } from "vitest";
import {
  distressMicroCopy,
  getStrings,
  renderResult,
  routesToClinician,
} from "../src/index.js";

describe("result rendering (copy §5-6)", () => {
  it("every tier produces a heading, body, next step, and the universal footer", () => {
    for (const tier of [0, 1, 2, 3] as const) {
      const r = renderResult({ tier, lowConfidence: false, moodFlag: false });
      expect(r.heading).toBeTruthy();
      expect(r.body).toBeTruthy();
      expect(r.nextStep).toBeTruthy();
      expect(r.footer).toContain("doesn't replace one");
    }
  });

  it("attaches the no-informant note on Tier 0/1 only", () => {
    const t0 = renderResult({ tier: 0, lowConfidence: true, moodFlag: false });
    const t1 = renderResult({ tier: 1, lowConfidence: true, moodFlag: false });
    const t3 = renderResult({ tier: 3, lowConfidence: true, moodFlag: false });
    const note = getStrings().appends.noInformant;

    expect(t0.appends).toContain(note);
    expect(t1.appends).toContain(note);
    expect(t3.appends).not.toContain(note); // higher tiers already route to a clinician
  });

  it("attaches the low-mood note on any tier when the mood screen is positive", () => {
    const note = getStrings().appends.moodPositive;
    expect(renderResult({ tier: 0, lowConfidence: false, moodFlag: true }).appends).toContain(note);
    expect(renderResult({ tier: 3, lowConfidence: false, moodFlag: true }).appends).toContain(note);
  });

  it("does not bake the distress micro-copy into the default render", () => {
    const r = renderResult({ tier: 3, lowConfidence: false, moodFlag: false });
    expect(r.appends).not.toContain(getStrings().appends.distress);
  });

  it("the copy is flagged as requiring clinician sign-off before launch", () => {
    const r = renderResult({ tier: 0, lowConfidence: false, moodFlag: false });
    expect(r.requiresClinicianSignoff).toBe(true);
    expect(r.signoffStatus).toBe("pending");
  });

  it("never asserts a verdict: no tier copy names the disease or claims 'you have X'", () => {
    // The invariant is no AFFIRMATIVE verdict (copy doc tone rules / scoring spec §11
    // "no verdict, ever"). Negated framing like "this isn't a diagnosis" is approved
    // §5 copy and is safety-positive, so "diagnosis" is intentionally not banned here.
    const banned = /\b(dementia|alzheimer'?s|you have)\b/i;
    const s = getStrings();
    for (const tier of ["0", "1", "2", "3"] as const) {
      const c = s.tiers[tier];
      expect(`${c.heading} ${c.body} ${c.nextStep}`).not.toMatch(banned);
    }
  });
});

describe("distress micro-copy §6 (Tier 2/3 only)", () => {
  it("returns the steadying line for Tier 2/3", () => {
    expect(distressMicroCopy(2)).toBeTruthy();
    expect(distressMicroCopy(3)).toBeTruthy();
  });

  it("returns null for Tier 0/1 — never a crisis dump for a screening result", () => {
    expect(distressMicroCopy(0)).toBeNull();
    expect(distressMicroCopy(1)).toBeNull();
  });
});

describe("routesToClinician", () => {
  it("Tier 2/3 route to a clinician", () => {
    expect(routesToClinician(2, false)).toBe(true);
    expect(routesToClinician(3, false)).toBe(true);
  });
  it("Tier 0/1 do not route — unless the mood screen flagged", () => {
    expect(routesToClinician(0, false)).toBe(false);
    expect(routesToClinician(1, true)).toBe(true);
  });
});
