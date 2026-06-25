import type { Tier } from "@dp/contracts";

// --- Wire DTOs: these mirror the Python analytics /evaluate contract exactly. ---

export interface AnalyticsBaseline {
  task: string;
  mean: number;
  sd: number;
  n_sessions: number;
}

export interface AnalyticsSession {
  session_id: string;
  sequence_index: number;
  elapsed_days: number;
  task_results: Array<{ task: string; raw_score: number }>;
}

export interface EvaluateRequest {
  age_band: string;
  baselines: AnalyticsBaseline[];
  monitoring_sessions: AnalyticsSession[];
}

export interface DeclineEventResult {
  method: "rci" | "slope" | "both";
  composite_z: number;
  confirming_sessions: string[];
  routed_tier: Tier | null;
}

export interface EvaluateResponse {
  decline_event: DeclineEventResult | null;
}

/** The detection compute boundary — the Python analytics service (system-arch §3). */
export interface AnalyticsClient {
  evaluate(req: EvaluateRequest): Promise<DeclineEventResult | null>;
}

/** HTTP client for the FastAPI analytics service. */
export class HttpAnalyticsClient implements AnalyticsClient {
  constructor(private readonly baseUrl: string) {}

  async evaluate(req: EvaluateRequest): Promise<DeclineEventResult | null> {
    const res = await fetch(`${this.baseUrl.replace(/\/$/, "")}/evaluate`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(req),
    });
    if (!res.ok) {
      throw new Error(`analytics /evaluate failed: ${res.status} ${await res.text()}`);
    }
    const body = (await res.json()) as EvaluateResponse;
    return body.decline_event;
  }
}
