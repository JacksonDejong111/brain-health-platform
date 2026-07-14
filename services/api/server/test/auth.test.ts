import { createHmac, generateKeyPairSync, type KeyObject, sign as cryptoSign } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { FastifyInstance } from "fastify";
import {
  buildApp,
  principalFromClaims,
  resolveVerifier,
  supabaseJwksVerifier,
  supabaseJwtVerifier,
  verifyHs256Jwt,
  type Jwk,
} from "../src/index.js";

// ---------------------------------------------------------------------------
// Offline HS256 signer — mints test tokens with a known secret. Mirrors how
// Supabase signs access tokens with the project JWT secret, so the verifier is
// exercised against the real wire format without any network/JWKS dependency.
// ---------------------------------------------------------------------------
const b64url = (buf: Buffer | string) =>
  (Buffer.isBuffer(buf) ? buf : Buffer.from(buf)).toString("base64url");

function signHs256(payload: Record<string, unknown>, secret: string, header: Record<string, unknown> = {}): string {
  const h = b64url(JSON.stringify({ alg: "HS256", typ: "JWT", ...header }));
  const p = b64url(JSON.stringify(payload));
  const sig = createHmac("sha256", secret).update(`${h}.${p}`).digest();
  return `${h}.${p}.${b64url(sig)}`;
}

const SECRET = "test-supabase-jwt-secret";
const FUTURE = 4_102_444_800; // year 2100
const employeeClaims = {
  role: "employee",
  sub: "11111111-1111-1111-1111-111111111111",
  tenant_id: "22222222-2222-2222-2222-222222222222",
  aud: "authenticated",
  exp: FUTURE,
};

describe("verifyHs256Jwt — signature, expiry, audience, algorithm", () => {
  it("accepts a well-formed token signed with the right secret", () => {
    const token = signHs256(employeeClaims, SECRET);
    const payload = verifyHs256Jwt(token, SECRET);
    expect(payload).not.toBeNull();
    expect(payload!.role).toBe("employee");
    expect(payload!.sub).toBe(employeeClaims.sub);
  });

  it("rejects a token signed with the WRONG secret (forged signature)", () => {
    const token = signHs256(employeeClaims, "attacker-secret");
    expect(verifyHs256Jwt(token, SECRET)).toBeNull();
  });

  it("rejects a tampered payload (signature no longer matches)", () => {
    const token = signHs256(employeeClaims, SECRET);
    const [h, , s] = token.split(".");
    const forged = b64url(JSON.stringify({ ...employeeClaims, role: "clinician" }));
    expect(verifyHs256Jwt(`${h}.${forged}.${s}`, SECRET)).toBeNull();
  });

  it("rejects an expired token", () => {
    const token = signHs256({ ...employeeClaims, exp: 1_000 }, SECRET); // long past
    expect(verifyHs256Jwt(token, SECRET)).toBeNull();
  });

  it("rejects a token with no exp (audit L6 — never treat as eternal)", () => {
    const { exp: _drop, ...noExp } = employeeClaims;
    const token = signHs256(noExp, SECRET); // validly signed, but carries no exp
    expect(verifyHs256Jwt(token, SECRET)).toBeNull();
  });

  it("rejects an audience mismatch when an audience is required", () => {
    const token = signHs256({ ...employeeClaims, aud: "anon" }, SECRET);
    expect(verifyHs256Jwt(token, SECRET, { audience: "authenticated" })).toBeNull();
    expect(verifyHs256Jwt(token, SECRET, { audience: "anon" })).not.toBeNull();
  });

  it('refuses alg:"none" and other non-HS256 algorithms (alg-confusion)', () => {
    const none = signHs256(employeeClaims, SECRET, { alg: "none" });
    expect(verifyHs256Jwt(none, SECRET)).toBeNull();
    const rs = signHs256(employeeClaims, SECRET, { alg: "RS256" });
    expect(verifyHs256Jwt(rs, SECRET)).toBeNull();
  });

  it("rejects structurally malformed tokens", () => {
    expect(verifyHs256Jwt("not-a-jwt", SECRET)).toBeNull();
    expect(verifyHs256Jwt("a.b", SECRET)).toBeNull();
    expect(verifyHs256Jwt("", SECRET)).toBeNull();
  });
});

describe("supabaseJwtVerifier — maps a verified Bearer token to a Principal", () => {
  const verify = supabaseJwtVerifier({ secret: SECRET, audience: "authenticated" });
  const req = (headers: Record<string, string>) => ({ headers }) as never;

  it("returns the principal for a valid Authorization: Bearer token", () => {
    const token = signHs256(employeeClaims, SECRET);
    const principal = verify(req({ authorization: `Bearer ${token}` }));
    expect(principal).not.toBeNull();
    expect(principal!.role).toBe("employee");
    expect(principal!.tenantId).toBe(employeeClaims.tenant_id);
    expect(principal!.authUserId).toBe(employeeClaims.sub);
  });

  it("ignores the unsigned x-dp-claims header entirely (no shim fallback)", () => {
    const forged = JSON.stringify({ role: "clinician", clinician_id: "c1" });
    expect(verify(req({ "x-dp-claims": forged }))).toBeNull();
  });

  it("returns null without an Authorization header, or with a forged token", () => {
    expect(verify(req({}))).toBeNull();
    expect(verify(req({ authorization: `Bearer ${signHs256(employeeClaims, "wrong")}` }))).toBeNull();
  });

  it("rejects an unknown role even when the signature is valid", () => {
    const token = signHs256({ ...employeeClaims, role: "superuser" }, SECRET);
    expect(verify(req({ authorization: `Bearer ${token}` }))).toBeNull();
  });
});

describe("principalFromClaims — Supabase app_role claim mapping", () => {
  it("uses app_role when present (a real Supabase token has role='authenticated')", () => {
    const p = principalFromClaims({
      role: "authenticated", // Supabase's reserved Postgres-role claim
      app_role: "employee", // injected by the Custom Access Token Hook
      sub: "u-1",
      tenant_id: "t-1",
    });
    expect(p).not.toBeNull();
    expect(p!.role).toBe("employee");
    expect(p!.authUserId).toBe("u-1");
    expect(p!.tenantId).toBe("t-1");
  });

  it("falls back to `role` when there's no app_role (dev shim / non-Supabase issuer)", () => {
    expect(principalFromClaims({ role: "employer_admin", tenant_id: "t-1" })!.role).toBe("employer_admin");
  });

  it("rejects a raw Supabase token with no app_role (role='authenticated' isn't a product role)", () => {
    expect(principalFromClaims({ role: "authenticated", sub: "u-1" })).toBeNull();
  });

  it("rejects an unknown app_role even if otherwise well-formed", () => {
    expect(principalFromClaims({ role: "authenticated", app_role: "superuser", sub: "u-1" })).toBeNull();
  });

  it("maps a clinician via app_role + clinician_id", () => {
    const p = principalFromClaims({ role: "authenticated", app_role: "clinician", sub: "u-9", clinician_id: "c-7" });
    expect(p!.role).toBe("clinician");
    expect(p!.clinicianId).toBe("c-7");
  });
});

// ---------------------------------------------------------------------------
// Offline ES256 (asymmetric) signer + JWKS — exercises the JWKS verifier without
// any network call: an EC P-256 keypair stands in for a Supabase signing key, its
// public half is published as a JWK, and the verifier resolves it by kid.
// ---------------------------------------------------------------------------
function makeEcKey(kid: string) {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "P-256" });
  const jwk = { ...(publicKey.export({ format: "jwk" }) as Record<string, unknown>), kid, alg: "ES256" } as Jwk;
  return { privateKey, jwk, kid };
}

function signEs256(payload: Record<string, unknown>, privateKey: KeyObject, kid: string): string {
  const header = b64url(JSON.stringify({ alg: "ES256", typ: "JWT", kid }));
  const p = b64url(JSON.stringify(payload));
  const sig = cryptoSign("sha256", Buffer.from(`${header}.${p}`), { key: privateKey, dsaEncoding: "ieee-p1363" });
  return `${header}.${p}.${b64url(sig)}`;
}

describe("supabaseJwksVerifier — asymmetric (ES256) verification via JWKS", () => {
  const keyA = makeEcKey("key-a");
  const req = (headers: Record<string, string>) => ({ headers }) as never;

  it("verifies a token signed by the JWKS key (resolved by kid)", async () => {
    const fetchJwks = vi.fn(async () => ({ keys: [keyA.jwk] }));
    const verify = supabaseJwksVerifier({ jwksUri: "https://proj/jwks", audience: "authenticated", fetchJwks });
    const token = signEs256(employeeClaims, keyA.privateKey, keyA.kid);
    const principal = await verify(req({ authorization: `Bearer ${token}` }));
    expect(principal).not.toBeNull();
    expect(principal!.role).toBe("employee");
    expect(fetchJwks).toHaveBeenCalledTimes(1);

    // Second verify with the same kid is served from cache (no refetch).
    await verify(req({ authorization: `Bearer ${signEs256(employeeClaims, keyA.privateKey, keyA.kid)}` }));
    expect(fetchJwks).toHaveBeenCalledTimes(1);
  });

  it("rejects a token signed by a key NOT in the JWKS", async () => {
    const attacker = makeEcKey("key-a"); // same kid, different (unpublished) key
    const verify = supabaseJwksVerifier({
      jwksUri: "https://proj/jwks",
      audience: "authenticated",
      fetchJwks: async () => ({ keys: [keyA.jwk] }),
    });
    const forged = signEs256(employeeClaims, attacker.privateKey, attacker.kid);
    expect(await verify(req({ authorization: `Bearer ${forged}` }))).toBeNull();
  });

  it("refuses an HS256 token presented to the asymmetric verifier (alg-confusion)", async () => {
    const verify = supabaseJwksVerifier({
      jwksUri: "https://proj/jwks",
      audience: "authenticated",
      fetchJwks: async () => ({ keys: [keyA.jwk] }),
    });
    const hs = signHs256(employeeClaims, SECRET);
    expect(await verify(req({ authorization: `Bearer ${hs}` }))).toBeNull();
  });

  it("picks up a rotated key on refetch (unknown kid -> refresh)", async () => {
    const keyB = makeEcKey("key-b");
    let published: Jwk[] = [keyA.jwk];
    const verify = supabaseJwksVerifier({
      jwksUri: "https://proj/jwks",
      audience: "authenticated",
      fetchJwks: async () => ({ keys: published }),
      minRefetchMs: 0, // allow refetch on every unknown kid (test exercises rotation)
    });
    const tokenB = signEs256(employeeClaims, keyB.privateKey, keyB.kid);
    expect(await verify(req({ authorization: `Bearer ${tokenB}` }))).toBeNull(); // not published yet
    published = [keyA.jwk, keyB.jwk]; // rotation
    expect(await verify(req({ authorization: `Bearer ${tokenB}` }))).not.toBeNull();
  });

  it("authenticates a realistic Supabase-shaped token (role='authenticated' + app_role)", async () => {
    const verify = supabaseJwksVerifier({
      jwksUri: "https://proj/jwks",
      audience: "authenticated",
      fetchJwks: async () => ({ keys: [keyA.jwk] }),
    });
    const supabaseClaims = {
      role: "authenticated", // Supabase's own claim — must NOT be read as the product role
      app_role: "employee", // injected by the Custom Access Token Hook
      sub: "11111111-1111-1111-1111-111111111111",
      tenant_id: "22222222-2222-2222-2222-222222222222",
      aud: "authenticated",
      exp: FUTURE,
    };
    const token = signEs256(supabaseClaims, keyA.privateKey, keyA.kid);
    const principal = await verify(req({ authorization: `Bearer ${token}` }));
    expect(principal!.role).toBe("employee");
    expect(principal!.tenantId).toBe(supabaseClaims.tenant_id);
  });

  it("enforces expiry and audience the same way as HS256", async () => {
    const verify = supabaseJwksVerifier({
      jwksUri: "https://proj/jwks",
      audience: "authenticated",
      fetchJwks: async () => ({ keys: [keyA.jwk] }),
    });
    const expired = signEs256({ ...employeeClaims, exp: 1_000 }, keyA.privateKey, keyA.kid);
    expect(await verify(req({ authorization: `Bearer ${expired}` }))).toBeNull();
    const wrongAud = signEs256({ ...employeeClaims, aud: "anon" }, keyA.privateKey, keyA.kid);
    expect(await verify(req({ authorization: `Bearer ${wrongAud}` }))).toBeNull();
  });
});

describe("resolveVerifier — fail-closed environment selection", () => {
  it("uses real JWT verification when SUPABASE_JWT_SECRET is set", () => {
    const verify = resolveVerifier({ SUPABASE_JWT_SECRET: SECRET } as NodeJS.ProcessEnv);
    const token = signHs256(employeeClaims, SECRET);
    expect(verify({ headers: { authorization: `Bearer ${token}` } } as never)).not.toBeNull();
    // The dev-shim header must NOT be honoured once a real verifier is selected.
    expect(verify({ headers: { "x-dp-claims": JSON.stringify(employeeClaims) } } as never)).toBeNull();
  });

  it("prefers asymmetric JWKS (derived from SUPABASE_URL) over the legacy HS256 secret", () => {
    // The JWKS verifier is async (it may fetch keys); the HS256 verifier is synchronous.
    // We assert the async one is chosen WITHOUT invoking it (no real network call in tests).
    const jwksVerify = resolveVerifier({
      SUPABASE_URL: "https://proj.supabase.co",
      SUPABASE_JWT_SECRET: SECRET,
    } as NodeJS.ProcessEnv);
    expect(jwksVerify.constructor.name).toBe("AsyncFunction");

    const hsVerify = resolveVerifier({ SUPABASE_JWT_SECRET: SECRET } as NodeJS.ProcessEnv);
    expect(hsVerify.constructor.name).toBe("Function");
  });

  it("REFUSES to fall back to the dev shim in production (throws)", () => {
    expect(() => resolveVerifier({ NODE_ENV: "production", DP_ALLOW_DEV_SHIM: "1" } as NodeJS.ProcessEnv)).toThrow(
      /refusing to start/i,
    );
  });

  it("REFUSES the dev shim when a real database is configured, even outside production (audit C1)", () => {
    expect(() =>
      resolveVerifier({ NODE_ENV: "test", DATABASE_URL: "postgres://x", DP_ALLOW_DEV_SHIM: "1" } as NodeJS.ProcessEnv),
    ).toThrow(/refusing to start/i);
  });

  it("REFUSES the dev shim unless it is explicitly opted into (no DP_ALLOW_DEV_SHIM)", () => {
    expect(() => resolveVerifier({ NODE_ENV: "test" } as NodeJS.ProcessEnv)).toThrow(/refusing to start/i);
  });

  it("allows the dev shim ONLY with explicit opt-in, no real DB, and non-production", () => {
    const verify = resolveVerifier({ NODE_ENV: "test", DP_ALLOW_DEV_SHIM: "1" } as NodeJS.ProcessEnv);
    const principal = verify({ headers: { "x-dp-claims": JSON.stringify(employeeClaims) } } as never);
    expect(principal!.role).toBe("employee");
  });

  it("refuses to construct the RLS-bypassing `service` role from inbound claims (audit H3)", () => {
    const verify = resolveVerifier({ NODE_ENV: "test", DP_ALLOW_DEV_SHIM: "1" } as NodeJS.ProcessEnv);
    expect(verify({ headers: { "x-dp-claims": JSON.stringify({ app_role: "service" }) } } as never)).toBeNull();
    expect(verify({ headers: { "x-dp-claims": JSON.stringify({ role: "service" }) } } as never)).toBeNull();
  });
});

describe("buildApp wiring — the JWT verifier guards real routes", () => {
  let app: FastifyInstance;
  afterEach(async () => {
    await app?.close();
  });

  it("rejects a forged x-dp-claims header when a JWT verifier is configured", async () => {
    app = buildApp({ authVerifier: supabaseJwtVerifier({ secret: SECRET, audience: "authenticated" }) });
    const res = await app.inject({
      method: "POST",
      url: "/intake",
      headers: { "x-dp-claims": JSON.stringify(employeeClaims) },
      payload: { ageBand: "75-79", scd: "scd_none" },
    });
    expect(res.statusCode).toBe(401);
  });

  it("admits a properly signed Bearer token", async () => {
    app = buildApp({ authVerifier: supabaseJwtVerifier({ secret: SECRET, audience: "authenticated" }) });
    const token = signHs256(employeeClaims, SECRET);
    const res = await app.inject({
      method: "POST",
      url: "/intake",
      headers: { authorization: `Bearer ${token}` },
      payload: {
        ageBand: "75-79",
        scd: "scd_none",
        informant: "inf_none",
        functional: "func_none",
        famhx: "famhx_no",
        hearing: "hearing_ok",
        cardiometabolic: [],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json().outcome).toBe("pre_test");
  });
});
