# Security Policy

This project is a **B2B brain-health screening/triage platform that handles special-category health
data** (GDPR Art. 9 / HIPAA-style PHI). The confidentiality of individual health data is the system's
highest-priority property. We take security reports seriously and welcome good-faith research.

## Reporting a vulnerability

**Please report privately — do not open a public issue for a security problem.**

- Preferred: use GitHub's **private vulnerability reporting** on this repository
  (**Security** tab → **Report a vulnerability**). This keeps the report confidential until a fix ships.
- Alternative: contact the maintainer through a private channel (add a `security@…` alias here before
  publishing the repo).

Please include: what you found, where (file / route / commit), the steps or proof-of-concept to
reproduce, and the impact you believe it has. We aim to **acknowledge within 5 business days** and to
agree on a disclosure timeline with you.

## In scope

- The confidentiality firewall (Postgres RLS + role separation) and any path that could let one role or
  tenant read another individual's health data.
- Authentication / authorization (`services/api/server/src/auth.ts`, `withPrincipal`, the app roles).
- The API (`services/api`), the client PWAs (`apps/*`), and the analytics service (`services/analytics`).
- Consent, audit-log integrity, and any handling of chat transcripts, screening answers, or clinical rows.

## Out of scope

- Third-party infrastructure we depend on (Supabase, Railway, the Anthropic API). Report issues in those
  to the respective vendor.
- Findings that require a compromised operator device, physical access, or social engineering.
- Missing best-practice headers with no demonstrated impact, volumetric DoS, and automated-scanner output
  without a working proof-of-concept.

## Rules for testing (important — this is health data)

- **Never test against real patient/employee data, and never attempt to access real PHI.** Use a local
  build with the dev-shim auth / synthetic seed (`DP_DEMO_SEED`), or your own throwaway Supabase project.
- Do not run automated scanners against a production deployment that holds real data.
- Do not exfiltrate, store, or share any data you encounter. If you believe you have accessed real PHI,
  stop immediately and tell us in the report.

## Safe harbor

We will not pursue or support legal action against researchers who, in good faith, follow this policy —
who test only in scope, avoid privacy violations and service disruption, and give us a reasonable chance
to remediate before any public disclosure. If in doubt about whether an action is authorized, ask first.

## Supported versions

Active development happens on `main`; fixes are applied there. There are no long-term support branches
for this pre-production prototype.

## Automated checks

Every push runs dependency and secret scanning in CI (`.github/workflows/ci.yml`), and Dependabot
(`.github/dependabot.yml`) opens update PRs for vulnerable dependencies. These complement, but do not
replace, coordinated disclosure of logic and access-control flaws.
