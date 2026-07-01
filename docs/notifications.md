# Notifications & invite delivery

Patient invites and clinician alerts are delivered through a **pluggable notifier** — we don't bundle
an email/SMS SDK. A hospital points `NOTIFY_WEBHOOK_URL` at their own gateway (which turns the payload
into email/SMS on their side), or a custom `Notifier` is injected in code. When unset, nothing is sent
and copy-link invites still work.

## Payloads (no PHI content)

`NotificationMessage` carries IDs + a link only — never screening answers/results — so a
misconfigured webhook can't leak health data. Kinds:

- `invite` — a patient screening link. `to` is the patient contact (transient; **never stored** by us).
- `screening_complete` — the care team is alerted when a screening is submitted (`meta`: screening/patient/clinician/org ids).
- `retest_due` — reserved for a scheduled retest-reminder job (not yet wired to a schedule).

## Config

- `NOTIFY_WEBHOOK_URL` — where messages are POSTed (`application/json`). `NOTIFY_TOKEN` — optional bearer.
- The gateway is responsible for resolving `meta.token`/`meta.path` into an absolute link and for the
  actual email/SMS transport and opt-out handling.

## Sending an invite

`POST /clinic/screenings` (and `/clinic/patients/:id/screen`) accept an optional `deliverTo` (email or
phone). When a notifier is configured, the link is sent there; otherwise the clinician copies the link.

## Retest-due reminders

`POST /admin/retest-reminders` (org_admin) computes the org's patients whose latest completed
screening is older than their retest interval (override `interval_days`, else the config default) and
emits a single `retest_due` digest to the notifier (care-team alert — patient **IDs + count only**).

**Scheduling** (the one remaining bit, quick to set up): point any scheduler at this endpoint on a
daily cron — an external cron/uptime pinger with an org_admin token, a Supabase scheduled Edge
Function, or a pg-boss `boss.schedule('retest-reminders', '0 8 * * *')` worker that calls the same
code. No provider lock-in.
