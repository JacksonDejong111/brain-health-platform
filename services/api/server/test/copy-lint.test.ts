import { describe, expect, it } from "vitest";
import {
  getSafetyConfig,
  getCrisisResourcesConfig,
  getConsentCopy,
  getClinicConsentCopy,
  getEligibilityCopy,
} from "@dp/config";
import { getStrings } from "@dp/routing";

/**
 * COPY-LINT (audit L18). The employee tier strings were the only user-facing copy guarded against
 * diagnostic language; the clinic/safety/consent surfaces were not. This lints the user-facing string
 * VALUES across those config surfaces for an AFFIRMATIVE disease verdict.
 *
 * The invariant is CLAUDE.md constraint 5 / scoring spec §11 ("no verdict, ever"): screening/triage
 * copy must not name the disease as the person's condition or say "you have X". Negated framing
 * ("this isn't a diagnosis") is approved §5 copy, so only the affirmative forms are banned.
 *
 * NOTE: this deliberately does NOT lint the clinician-only decision-support notes in
 * apps/clinic/public/i18n.js — those hedged, clinician-facing pattern descriptions are a separate,
 * sign-off-gated finding (audit L13), not part of this guard.
 */
const BANNED = /\b(dementia|alzheimer'?s|you have)\b/i;

// Keys that hold maintainer metadata or detection regexes — documentation/machinery, never shown to a
// user, so they are excluded from the copy lint (a detection pattern may legitimately mention a term).
const SKIP_KEYS = new Set(["version", "status", "note", "patterns", "pattern", "regex", "llm_detection_bias"]);

function userStrings(node: unknown, path = ""): { path: string; value: string }[] {
  if (typeof node === "string") return [{ path, value: node }];
  if (Array.isArray(node)) return node.flatMap((v, i) => userStrings(v, `${path}[${i}]`));
  if (node && typeof node === "object") {
    return Object.entries(node).flatMap(([k, v]) =>
      k.startsWith("_") || SKIP_KEYS.has(k) ? [] : userStrings(v, path ? `${path}.${k}` : k),
    );
  }
  return [];
}

describe("copy-lint — no affirmative disease verdict in user-facing copy (audit L18)", () => {
  const surfaces: { name: string; config: unknown }[] = [
    { name: "safety-interrupt", config: getSafetyConfig() },
    { name: "crisis-resources", config: getCrisisResourcesConfig() },
    { name: "consent-copy", config: getConsentCopy() },
    { name: "clinic-consent-copy", config: getClinicConsentCopy() },
    { name: "eligibility-copy", config: getEligibilityCopy() },
  ];

  for (const { name, config } of surfaces) {
    it(`${name} names no disease and asserts no verdict`, () => {
      const offenders = userStrings(config).filter((s) => BANNED.test(s.value));
      expect(offenders).toEqual([]);
    });
  }

  it("routing result strings name no disease (every shipped locale)", () => {
    // getStrings falls back to en; extend the list as locales are added.
    for (const locale of ["en"]) {
      const offenders = userStrings(getStrings(locale)).filter((s) => BANNED.test(s.value));
      expect(offenders).toEqual([]);
    }
  });

  it("the extractor actually scans copy (guard against a vacuous pass)", () => {
    // If a refactor ever broke userStrings so it returned nothing, every lint above would pass
    // vacuously. Assert it pulls a non-trivial amount of real copy, and that it CAN catch a verdict.
    const total = surfaces.reduce((n, s) => n + userStrings(s.config).length, 0);
    expect(total).toBeGreaterThan(10);
    expect(userStrings({ body: "you have dementia" }).some((s) => BANNED.test(s.value))).toBe(true);
  });
});
