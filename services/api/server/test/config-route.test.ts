import { afterEach, describe, expect, it } from "vitest";
import type { FastifyInstance } from "fastify";
import { buildApp } from "../src/index.js";

/**
 * GET /config — public client bootstrap. The static PWAs read it to decide whether to do
 * real Supabase login (LIVE) or fall back to the dev-shim header (DEV). Values are public
 * (Supabase URL + anon key), so this route is intentionally unauthenticated.
 */
describe("GET /config — public client bootstrap", () => {
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
  });

  it("returns nulls when Supabase isn't configured (signals dev-shim mode)", async () => {
    app = buildApp({});
    const res = await app.inject({ method: "GET", url: "/config" });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ supabaseUrl: null, supabaseAnonKey: null });
  });

  it("returns the configured public values (signals live-auth mode)", async () => {
    app = buildApp({
      publicConfig: { supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "anon-key" },
    });
    const res = await app.inject({ method: "GET", url: "/config" });
    expect(res.json()).toEqual({ supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "anon-key" });
  });

  it("is reachable without authentication", async () => {
    app = buildApp({ publicConfig: { supabaseUrl: "https://proj.supabase.co", supabaseAnonKey: "k" } });
    const res = await app.inject({ method: "GET", url: "/config" }); // no auth header
    expect(res.statusCode).toBe(200);
  });
});
