/**
 * Consented screening audio -> Supabase Storage (Priority 1). Uploads a raw audio clip of the patient's
 * SPEECH during a spoken task to a PRIVATE bucket, under a token-scoped path, via the service-role key.
 * We store it for FUTURE speech analysis; nothing analyzes it now.
 *
 * No-op (returns null) unless SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY are configured — so the feature
 * degrades cleanly to "transcript only" until storage is provisioned. Dependency-free (uses global fetch,
 * consistent with the rest of the server's Supabase calls).
 *
 * SECURITY: audio is health data (and biometric). The bucket MUST be PRIVATE (default deny-all RLS) so
 * ONLY this service role can read/write it — it sits outside the employer firewall like the rest of the
 * clinic data, reachable only through the trusted backend.
 */
export interface AudioStoreConfig {
  url?: string;
  serviceRoleKey?: string;
  bucket?: string;
}

const EXT: Record<string, string> = {
  "audio/webm": "webm",
  "audio/ogg": "ogg",
  "audio/mp4": "m4a",
  "audio/mpeg": "mp3",
  "audio/wav": "wav",
};

export const DEFAULT_AUDIO_BUCKET = "screening-audio";

export function audioStoreConfigured(cfg: AudioStoreConfig): boolean {
  return !!(cfg.url && cfg.serviceRoleKey);
}

/** Build the token-scoped object path (exported for tests / listing by prefix). */
export function audioObjectPath(token: string, task: string, contentType: string, stamp: number): string {
  const ext = EXT[(contentType || "").split(";")[0]!.trim()] || "webm";
  const safeTask = (task || "audio").replace(/[^a-z_]/gi, "").slice(0, 24) || "audio";
  const safeToken = token.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  return `${safeToken}/${safeTask}-${stamp}.${ext}`;
}

/** Upload the clip; returns the stored object path, or null if storage isn't configured. Throws on a
 *  transport/status error so the caller can decide (the route swallows it — audio is best-effort). */
export async function uploadScreeningAudio(
  cfg: AudioStoreConfig,
  token: string,
  task: string,
  contentType: string,
  body: Buffer,
  stamp: number,
): Promise<string | null> {
  if (!audioStoreConfigured(cfg) || !body || !body.length) return null;
  const bucket = cfg.bucket || DEFAULT_AUDIO_BUCKET;
  const path = audioObjectPath(token, task, contentType, stamp);
  const res = await fetch(`${cfg.url!.replace(/\/$/, "")}/storage/v1/object/${bucket}/${encodeURI(path)}`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${cfg.serviceRoleKey}`,
      "content-type": contentType || "application/octet-stream",
      "x-upsert": "true",
    },
    body,
  });
  if (!res.ok) throw new Error(`screening audio upload failed: ${res.status}`);
  return path;
}
