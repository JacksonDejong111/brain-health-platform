import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/index.js";

/** GET /instruments serves the real questions; POST /instruments/:name/score scores them. */
describe("instrument content + scoring endpoints", () => {
  let app: FastifyInstance;
  beforeEach(() => {
    app = buildApp();
  });
  afterEach(async () => {
    await app.close();
  });

  it("serves the canonical instruments with their real items", async () => {
    const res = await app.inject({ method: "GET", url: "/instruments" });
    expect(res.statusCode).toBe(200);
    const { instruments } = res.json();
    for (const name of ["ad8", "iqcode", "faq", "phq2", "phq9", "gpcog"]) {
      expect(instruments[name]).toBeTruthy();
      expect(instruments[name].items.length).toBeGreaterThan(0);
    }
    expect(instruments.ad8.items.length).toBe(8);
    expect(instruments.phq2.items.length).toBe(2);
    // Engine internals (cutoffs/LRs) are NOT exposed in the content endpoint.
    expect(instruments.ad8.lr).toBeUndefined();
  });

  it("scores AD8 from booleans (positive at >= 2)", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/instruments/ad8/score",
      payload: { responses: [true, true, false, false, false, false, false, false] },
    });
    expect(res.json()).toMatchObject({ score: 2, positive: true });
  });

  it("scores PHQ-9 with a severity band and the self-harm flag", async () => {
    const res = await app.inject({
      method: "POST",
      url: "/instruments/phq9/score",
      payload: { responses: [2, 2, 2, 2, 2, 0, 0, 0, 1] }, // sum 11, item 9 > 0
    });
    const body = res.json();
    expect(body.positive).toBe(true);
    expect(body.interpretation).toBe("moderate");
    expect(body.selfHarm).toBe(true);
  });

  it("404s on an unknown instrument", async () => {
    const res = await app.inject({ method: "POST", url: "/instruments/nope/score", payload: { responses: [1] } });
    expect(res.statusCode).toBe(404);
  });
});
