import { createHmac, createPublicKey, type KeyObject, timingSafeEqual, verify as cryptoVerify } from "node:crypto";
import type { FastifyRequest } from "fastify";
import type { Principal, PrincipalRole } from "@dp/contracts";

/**
 * Product roles that may be constructed from an INBOUND token's claims. `service` is deliberately
 * EXCLUDED: it maps to the owner/service Postgres connection (APP_ROLE.service === null) which bypasses
 * RLS entirely, so it must never be reachable from a caller-supplied `app_role`/`role` claim — it is an
 * internal-only role for jobs/migrations. Accepting it inbound would be a full RLS bypass primitive
 * (defense in depth behind the JWT verifier + the Supabase custom-claim hook).
 */
const INBOUND_ROLES = new Set<PrincipalRole>(["employee", "employer_admin", "clinician", "org_admin"]);

/** A request -> Principal resolver. May be async (JWKS fetch). The whole API depends only on
 *  the resulting Principal, so the verification strategy is isolated behind this type. */
export type PrincipalVerifier = (request: FastifyRequest) => Principal | null | Promise<Principal | null>;

/**
 * Build a Principal from verified JWT claims. Maps the `role` claim to a product role and
 * carries the claims forward as the string map that becomes Postgres `request.jwt.claims`
 * (the firewall's RLS reads `sub`, `tenant_id`, `clinician_id` from it — see migration 0002).
 *
 * Non-string claim values are coerced to strings (primitives) or dropped (nested objects),
 * because `request.jwt.claims` is consumed via Postgres `->>` text extraction.
 */
export function principalFromClaims(raw: Record<string, unknown>): Principal | null {
  // A real Supabase Auth JWT carries `role: "authenticated"` (a Postgres role) and puts the
  // PRODUCT role in a custom `app_role` claim, injected by a Custom Access Token Hook (see
  // db/supabase/custom_access_token_hook.sql). Prefer `app_role`; fall back to `role` so the
  // dev shim and any non-Supabase issuer keep working.
  const role = typeof raw.app_role === "string" ? raw.app_role : raw.role;
  if (typeof role !== "string" || !INBOUND_ROLES.has(role as PrincipalRole)) return null;

  const claims: Record<string, string> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (typeof v === "string") claims[k] = v;
    else if (typeof v === "number" || typeof v === "boolean") claims[k] = String(v);
    // nested objects/arrays are intentionally omitted from the GUC string map
  }

  return {
    role: role as PrincipalRole,
    claims,
    authUserId: typeof raw.sub === "string" ? raw.sub : undefined,
    tenantId: typeof raw.tenant_id === "string" ? raw.tenant_id : undefined,
    clinicianId: typeof raw.clinician_id === "string" ? raw.clinician_id : undefined,
    orgId: typeof raw.org_id === "string" ? raw.org_id : undefined,
  };
}

// ---------------------------------------------------------------------------
// Shared JWT decoding + standard-claim validation.
// ---------------------------------------------------------------------------
interface DecodedJwt {
  header: Record<string, unknown>;
  payload: Record<string, unknown>;
  signingInput: string;
  signature: Buffer;
}

function decodeJwt(token: string): DecodedJwt | null {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  const [h, p, s] = parts as [string, string, string];
  try {
    return {
      header: JSON.parse(Buffer.from(h, "base64url").toString("utf8")),
      payload: JSON.parse(Buffer.from(p, "base64url").toString("utf8")),
      signingInput: `${h}.${p}`,
      signature: Buffer.from(s, "base64url"),
    };
  } catch {
    return null;
  }
}

// Small tolerance (seconds) for clock drift between the token issuer and this server, so a valid
// token isn't spuriously rejected right at its exp/nbf boundary by a slightly-off clock.
const CLOCK_SKEW_S = 60;

/** Validate exp/nbf and (if required) aud. Returns false on any failure. */
function claimsValid(payload: Record<string, unknown>, opts: { audience?: string; now?: number }): boolean {
  const now = opts.now ?? Math.floor(Date.now() / 1000);
  // Require a numeric exp (audit L6): a signed token with no exp would otherwise never expire, so a
  // one-time leak would be permanent. Real Supabase tokens always issue exp; a token without one is
  // rejected rather than treated as eternal.
  if (typeof payload.exp !== "number") return false;
  // Allow the token to live CLOCK_SKEW_S past exp / become valid CLOCK_SKEW_S before nbf.
  if (now >= payload.exp + CLOCK_SKEW_S) return false;
  if (typeof payload.nbf === "number" && now < payload.nbf - CLOCK_SKEW_S) return false;
  if (opts.audience !== undefined) {
    const aud = payload.aud;
    const ok = Array.isArray(aud) ? aud.includes(opts.audience) : aud === opts.audience;
    if (!ok) return false;
  }
  return true;
}

// ---------------------------------------------------------------------------
// Symmetric (HS256) — Supabase legacy / project JWT secret.
// ---------------------------------------------------------------------------

/**
 * Verify an HS256 JWT against a shared secret and return its payload, or null if the token
 * is malformed, the signature is wrong, it has expired, or the audience doesn't match.
 * Uses only `node:crypto`. HS256 is Supabase's legacy/project-secret signing mode.
 */
export function verifyHs256Jwt(
  token: string,
  secret: string,
  opts: { audience?: string; now?: number } = {},
): Record<string, unknown> | null {
  const decoded = decodeJwt(token);
  if (!decoded) return null;

  // Reject anything that isn't an HS256 JWT — never honour `alg: "none"` or an asymmetric
  // alg against a shared secret (classic JWT algorithm-confusion attack).
  if (decoded.header.alg !== "HS256") return null;
  if (decoded.header.typ !== undefined && decoded.header.typ !== "JWT") return null;

  const expected = createHmac("sha256", secret).update(decoded.signingInput).digest();
  if (expected.length !== decoded.signature.length || !timingSafeEqual(expected, decoded.signature)) return null;
  if (!claimsValid(decoded.payload, opts)) return null;
  return decoded.payload;
}

/**
 * Production verifier (legacy mode): verify a Supabase JWT from `Authorization: Bearer <jwt>`
 * (HS256 / project JWT secret) and map its claims to a Principal. Returns null on any failure.
 */
export function supabaseJwtVerifier(opts: { secret: string; audience?: string }): PrincipalVerifier {
  return (request) => {
    const token = bearerToken(request);
    if (!token) return null;
    const audience = opts.audience !== undefined ? { audience: opts.audience } : {};
    const payload = verifyHs256Jwt(token, opts.secret, audience);
    return payload ? principalFromClaims(payload) : null;
  };
}

// ---------------------------------------------------------------------------
// Asymmetric (RS256/ES256) via JWKS — Supabase's newer default signing keys.
// ---------------------------------------------------------------------------
const ASYM_ALGS: Record<string, { hash: string; ec: boolean }> = {
  RS256: { hash: "sha256", ec: false },
  RS384: { hash: "sha384", ec: false },
  RS512: { hash: "sha512", ec: false },
  ES256: { hash: "sha256", ec: true },
  ES384: { hash: "sha384", ec: true },
  ES512: { hash: "sha512", ec: true },
};

/**
 * Verify a JWT signed with an asymmetric key (RSA or ECDSA) against a resolved public key.
 * Rejects HMAC and unsigned algorithms (a key-confusion guard: an asymmetric verifier must
 * never accept a symmetric or unsigned token). EC signatures are read in JOSE's raw r||s form.
 */
export function verifyAsymmetricJwt(
  token: string,
  key: KeyObject,
  opts: { audience?: string; now?: number } = {},
): Record<string, unknown> | null {
  const decoded = decodeJwt(token);
  if (!decoded) return null;
  const alg = decoded.header.alg;
  const spec = typeof alg === "string" ? ASYM_ALGS[alg] : undefined;
  if (!spec) return null;
  if (decoded.header.typ !== undefined && decoded.header.typ !== "JWT") return null;

  let ok = false;
  try {
    const keyArg = spec.ec ? { key, dsaEncoding: "ieee-p1363" as const } : key;
    ok = cryptoVerify(spec.hash, Buffer.from(decoded.signingInput), keyArg, decoded.signature);
  } catch {
    return null;
  }
  if (!ok) return null;
  if (!claimsValid(decoded.payload, opts)) return null;
  return decoded.payload;
}

export interface Jwk {
  kid?: string;
  kty: string;
  alg?: string;
  [k: string]: unknown;
}
export type FetchJwks = (uri: string) => Promise<{ keys: Jwk[] }>;

const defaultFetchJwks: FetchJwks = async (uri) => {
  const res = await fetch(uri);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  return (await res.json()) as { keys: Jwk[] };
};

/**
 * Fetches and caches a JWKS, resolving public keys by `kid`. Handles key rotation by
 * refetching on an unknown kid — but rate-limited (`minRefetchMs`) so a flood of bogus kids
 * can't turn into a fetch-amplification DoS. Keeps stale keys if a refetch fails.
 */
export class JwksKeyStore {
  private keys = new Map<string, KeyObject>();
  private lastFetch = 0;

  constructor(
    private readonly uri: string,
    private readonly fetchJwks: FetchJwks = defaultFetchJwks,
    private readonly minRefetchMs = 60_000,
  ) {}

  async getKey(kid: string | undefined): Promise<KeyObject | null> {
    if (kid && this.keys.has(kid)) return this.keys.get(kid)!;
    const now = Date.now();
    if (this.keys.size === 0 || now - this.lastFetch >= this.minRefetchMs) {
      try {
        await this.refresh(now);
      } catch {
        // keep whatever (possibly stale) keys we already have
      }
    }
    if (kid) return this.keys.get(kid) ?? null;
    // No kid in the token header: only safe if the JWKS has exactly one key.
    return this.keys.size === 1 ? [...this.keys.values()][0]! : null;
  }

  private async refresh(now: number): Promise<void> {
    const { keys } = await this.fetchJwks(this.uri);
    this.lastFetch = now;
    const next = new Map<string, KeyObject>();
    for (const jwk of keys) {
      try {
        const ko = createPublicKey({ key: jwk as never, format: "jwk" });
        const id = typeof jwk.kid === "string" && jwk.kid ? jwk.kid : `__nokid_${next.size}`;
        // Don't let a duplicate `kid` silently overwrite an earlier key (key-substitution sharp
        // edge): first definition wins.
        if (next.has(id)) continue;
        next.set(id, ko);
      } catch {
        // skip a malformed/unsupported key rather than failing the whole set
      }
    }
    this.keys = next;
  }
}

/**
 * Production verifier (current mode): verify a Supabase JWT signed with an asymmetric
 * signing key (RSA or ECDSA), resolving the public key from the project's JWKS endpoint by `kid`.
 */
export function supabaseJwksVerifier(opts: {
  jwksUri: string;
  audience?: string;
  fetchJwks?: FetchJwks;
  minRefetchMs?: number;
}): PrincipalVerifier {
  const store = new JwksKeyStore(opts.jwksUri, opts.fetchJwks, opts.minRefetchMs);
  return async (request) => {
    const token = bearerToken(request);
    if (!token) return null;
    const decoded = decodeJwt(token);
    if (!decoded) return null;
    const kid = typeof decoded.header.kid === "string" ? decoded.header.kid : undefined;
    const key = await store.getKey(kid);
    if (!key) return null;
    const audience = opts.audience !== undefined ? { audience: opts.audience } : {};
    const payload = verifyAsymmetricJwt(token, key, audience);
    return payload ? principalFromClaims(payload) : null;
  };
}

function bearerToken(request: FastifyRequest): string | null {
  const auth = request.headers["authorization"];
  if (typeof auth !== "string") return null;
  const match = /^Bearer\s+(.+)$/i.exec(auth.trim());
  return match ? match[1]! : null;
}

// ---------------------------------------------------------------------------
// Dev shim + environment-driven selection.
// ---------------------------------------------------------------------------

/**
 * DEV SHIM verifier: reads claims from the unsigned `x-dp-claims` header (JSON). It trusts
 * the caller completely, so it lets anyone forge any role — it MUST NOT run in production.
 * `resolveVerifier` only selects this outside production and only when no JWT key is set.
 */
export const parsePrincipal: PrincipalVerifier = (request) => {
  const raw = request.headers["x-dp-claims"];
  if (typeof raw !== "string") return null;
  let claims: Record<string, unknown>;
  try {
    claims = JSON.parse(raw);
  } catch {
    return null;
  }
  return principalFromClaims(claims);
};

let warnedDevShim = false;

/**
 * Pick the request verifier from the environment, FAIL-CLOSED, preferring asymmetric keys:
 *   - `SUPABASE_JWKS_URI` (or derived from `SUPABASE_URL`) -> verify via JWKS (RSA/ECDSA).
 *   - else `SUPABASE_JWT_SECRET`                           -> verify HS256 (legacy secret).
 *   - else, if a real DB is configured OR NODE_ENV=production OR the shim isn't explicitly enabled
 *                                                          -> throw; the dev shim must not ship.
 *   - else (explicit opt-in, no real DB, non-production)   -> dev shim (unsigned header), warned once.
 *
 * This is the confidentiality firewall's auth boundary: the firewall's RLS trusts the claims this
 * produces, so a forgeable shim reaching real data would defeat it entirely. The dev shim is therefore
 * gated on THREE independent conditions, none of which is a single ambient string: no real database
 * (`DATABASE_URL` unset), not production, AND an explicit `DP_ALLOW_DEV_SHIM=1` opt-in. (Audit C1: the
 * previous guard keyed only on `NODE_ENV !== "production"`, so a deployment with real PHI but a missing
 * Supabase env and an unset/typo'd NODE_ENV would silently trust forged claims.)
 */
export function resolveVerifier(env: NodeJS.ProcessEnv = process.env): PrincipalVerifier {
  const audience = env.SUPABASE_JWT_AUD ?? "authenticated";
  const jwksUri =
    env.SUPABASE_JWKS_URI ??
    (env.SUPABASE_URL ? `${env.SUPABASE_URL.replace(/\/$/, "")}/auth/v1/.well-known/jwks.json` : undefined);
  if (jwksUri) return supabaseJwksVerifier({ jwksUri, audience });

  const secret = env.SUPABASE_JWT_SECRET;
  if (secret) return supabaseJwtVerifier({ secret, audience });

  // No real verifier configured. The unsigned x-dp-claims shim is permitted ONLY when it cannot reach
  // real data and has been explicitly opted into. Any of these conditions being true fails the boot.
  const hasRealDb = !!env.DATABASE_URL;
  const isProd = env.NODE_ENV === "production";
  const shimOptIn = env.DP_ALLOW_DEV_SHIM === "1";
  if (hasRealDb || isProd || !shimOptIn) {
    throw new Error(
      "@dp/api refusing to start: configure SUPABASE_JWKS_URI/SUPABASE_URL (asymmetric keys) or " +
        "SUPABASE_JWT_SECRET (legacy HS256). The x-dp-claims dev shim lets any caller forge a role, which " +
        "would defeat the confidentiality firewall — it is allowed ONLY with DP_ALLOW_DEV_SHIM=1, no " +
        "DATABASE_URL, and NODE_ENV!=production. " +
        `(DATABASE_URL ${hasRealDb ? "set" : "unset"}, NODE_ENV=${env.NODE_ENV ?? "unset"}, ` +
        `DP_ALLOW_DEV_SHIM=${env.DP_ALLOW_DEV_SHIM ?? "unset"}.)`,
    );
  }
  if (!warnedDevShim) {
    warnedDevShim = true;
    // eslint-disable-next-line no-console
    console.warn(
      "[@dp/api] AUTH DEV SHIM active: trusting the unsigned x-dp-claims header. " +
        "Set SUPABASE_JWKS_URI/SUPABASE_URL or SUPABASE_JWT_SECRET to verify real Supabase JWTs. Never deploy this.",
    );
  }
  return parsePrincipal;
}
