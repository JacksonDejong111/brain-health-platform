# /apps — client surfaces (three roles)

Per `CLAUDE.md` and `system-architecture.md` §8. **Not built this session** (the session
scope is the multi-tenant schema + confidentiality firewall + tests; no client/feature work).
These are placeholders marking the three role surfaces:

- `employee/` — React Native / Expo app + PWA: tests, baseline, trends, results, reminders.
  The only surface that ever shows an individual's health data — to that individual only.
- `employer-web/` — employer-admin dashboard: **aggregate, de-identified engagement metrics ONLY**.
  Must have no code path to any individual health row (the firewall is enforced at the DB layer;
  this surface reads only the aggregate views).
- `clinician-web/` — clinician portal: consented referrals (Delonia network) only.
