import { describe, expect, it } from "vitest";
import { audioObjectPath, audioStoreConfigured } from "../src/audio-store.js";

describe("audio-store helpers", () => {
  it("is only configured when both the URL and the service-role key are present", () => {
    expect(audioStoreConfigured({})).toBe(false);
    expect(audioStoreConfigured({ url: "https://x.supabase.co" })).toBe(false);
    expect(audioStoreConfigured({ serviceRoleKey: "k" })).toBe(false);
    expect(audioStoreConfigured({ url: "https://x.supabase.co", serviceRoleKey: "k" })).toBe(true);
  });

  it("builds a token-scoped path, sanitizes token/task, and maps the extension from the content type", () => {
    const p = audioObjectPath("tok_ABC-123", "free_recall", "audio/webm;codecs=opus", 1000);
    expect(p).toBe("tok_ABC-123/free_recall-1000.webm");
    // Unknown content type -> webm; junk in the task is stripped; empty task -> "audio".
    expect(audioObjectPath("t", "fluency!!", "audio/ogg", 5)).toBe("t/fluency-5.ogg");
    expect(audioObjectPath("t", "", "application/json", 5)).toBe("t/audio-5.webm");
    // A path-traversal-y token can't escape its prefix (slashes/dots stripped).
    expect(audioObjectPath("../../etc", "x", "audio/webm", 5)).toBe("etc/x-5.webm");
  });
});
