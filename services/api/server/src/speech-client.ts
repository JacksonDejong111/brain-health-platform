/**
 * Client for the analytics speech endpoint (§3). The only caller is the consent-gated
 * /me/speech-analysis route, which checks consent BEFORE calling — so `consented: true`
 * is sent here (the Python endpoint also gates, as defense in depth).
 */
export interface SpeechAnalysisResult {
  qualityStatus: string; // valid | discarded | refused
  speechPositive?: boolean;
  lrSpeech?: number;
}

export interface SpeechAnalyticsClient {
  analyze(transcript: string): Promise<SpeechAnalysisResult>;
  /**
   * Self-hosted speech-to-text (Priority 1). Sends a raw audio clip to the analytics service's
   * in-house Whisper and returns the transcript. Used as the cross-browser voice-INPUT fallback
   * (Edge/Firefox); the transcript feeds the SAME deterministic scorer as typed text.
   */
  transcribe(audio: Buffer, contentType: string, lang: string): Promise<string>;
}

export class HttpSpeechAnalyticsClient implements SpeechAnalyticsClient {
  constructor(private readonly baseUrl: string) {}

  async analyze(transcript: string): Promise<SpeechAnalysisResult> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/speech/analyze`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ transcript, consented: true }),
    });
    if (!res.ok) throw new Error(`analytics /speech/analyze failed: ${res.status}`);
    const body = (await res.json()) as {
      quality_status: string;
      speech_positive?: boolean;
      lr_speech?: number;
    };
    return { qualityStatus: body.quality_status, speechPositive: body.speech_positive, lrSpeech: body.lr_speech };
  }

  async transcribe(audio: Buffer, contentType: string, lang: string): Promise<string> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/transcribe?lang=${encodeURIComponent(lang || "en")}`, {
      method: "POST",
      headers: { "content-type": contentType || "audio/webm" },
      body: audio,
    });
    if (!res.ok) throw new Error(`analytics /transcribe failed: ${res.status}`);
    const body = (await res.json()) as { text?: string };
    return typeof body.text === "string" ? body.text : "";
  }
}
