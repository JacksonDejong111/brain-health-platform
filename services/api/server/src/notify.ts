// Notifications — pluggable delivery for patient invites and clinician alerts. We don't bundle an
// email/SMS SDK; instead a hospital wires their own gateway behind a webhook (HttpNotifier) or a
// custom Notifier. Messages carry IDs + a link, never screening CONTENT (no PHI answers/results),
// so a misconfigured webhook can't leak health data. Off by default (NoopNotifier).

export interface NotificationMessage {
  kind: "invite" | "screening_complete" | "retest_due";
  /** Recipient contact (email/phone) for patient-facing sends — transient, never stored by us. */
  to?: string;
  subject: string;
  body: string;
  /** Structured context — IDs only, no PHI content. */
  meta?: Record<string, unknown>;
}

export interface NotifyResult {
  ok: boolean;
  status?: number;
  detail?: string;
}

export interface Notifier {
  notify(msg: NotificationMessage): Promise<NotifyResult>;
}

/** Default: delivery disabled (no-op). */
export class NoopNotifier implements Notifier {
  async notify(): Promise<NotifyResult> {
    return { ok: true };
  }
}

/** POSTs the message to a configured webhook; the hospital's gateway turns it into email/SMS. */
export class HttpNotifier implements Notifier {
  constructor(private readonly url: string, private readonly token?: string) {}
  async notify(msg: NotificationMessage): Promise<NotifyResult> {
    try {
      const res = await fetch(this.url, {
        method: "POST",
        headers: { "content-type": "application/json", ...(this.token ? { authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify(msg),
      });
      return { ok: res.ok, status: res.status, detail: res.ok ? undefined : await res.text().catch(() => undefined) };
    } catch (e) {
      return { ok: false, detail: e instanceof Error ? e.message : "notify_failed" };
    }
  }
}
