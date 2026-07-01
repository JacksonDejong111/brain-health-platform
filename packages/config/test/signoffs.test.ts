import { describe, expect, it } from "vitest";
import { getConfigSignoffs, getConfigSignoffStatus } from "../src/index.js";

describe("clinical config sign-off registry", () => {
  it("lists the clinical/legal configs and reports which are unsigned", () => {
    const status = getConfigSignoffStatus();
    const keys = Object.keys(getConfigSignoffs().configs);
    // The registry must cover the safety-critical configs.
    expect(keys).toEqual(expect.arrayContaining(["scoring", "clinic-consent", "safety-interrupt", "diagnostic-tiers"]));
    // Nothing is signed off yet (placeholder), so the production boot gate would flag them all.
    expect(status.allSigned).toBe(false);
    expect(status.unsigned).toEqual(expect.arrayContaining(["scoring", "clinic-consent"]));
  });
});
