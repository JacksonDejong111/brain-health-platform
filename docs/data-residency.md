# Data residency & processing (GDPR / HIPAA posture)

> Status: PLACEHOLDER posture for procurement review. Confirm each row against the actual provisioned
> infrastructure and the signed contracts before a hospital go-live. This document is the answer to the
> "where does patient data live, and who processes it?" question a hospital IT/procurement review asks.

## Why this matters

The platform handles **GDPR Article 9 special-category (health) data** and, for US deployments,
**HIPAA-covered PHI**. For a Spanish/EU hospital, EU data residency is typically mandatory, and every
processor that touches PHI must be covered by a Data Processing Agreement (and, where data leaves the
EU, an approved transfer mechanism — SCCs / adequacy).

## Where patient data physically lives

| Data | Store | Region — REQUIRED | How it's pinned |
|---|---|---|---|
| All PHI (screenings, answers, chat transcripts, safety flags, speech samples, audit log) | Supabase Postgres | **EU (e.g. `eu-central-1`, Frankfurt)** | Set at Supabase **project creation** — region cannot be changed later. Verify in the Supabase dashboard. |
| App tier (Fastify API + static clients) | Render (or Railway) | **EU (Frankfurt)** | `render.yaml` → `region: frankfurt`. For Railway, select an EU region for the service. |
| Backups / PITR | Supabase managed | Same region as the project | Inherits the project region. |

**Action for go-live:** confirm the Supabase project was created in an EU region. If it was created in
a US region, the project must be **recreated** in the EU and data migrated — region is immutable per
project.

## Processors / sub-processors that touch PHI

| Processor | What it receives | Basis required | Status |
|---|---|---|---|
| Supabase | All PHI at rest | DPA + EU region | ⚠ confirm DPA signed + EU project |
| Render / Railway | PHI in transit (app tier) | DPA + EU region | ⚠ confirm DPA + EU region |
| Anthropic (LLM) | **Chat-transcript content** of health conversations (employee `/chat` surface only) | BAA + Zero-Data-Retention + EU routing | ⚠ see `docs/llm-subprocessor.md` — **release blocker for `/chat`** |

The clinical product (`/clinic` + `/screen`, the actively-maintained surface) does **not** use the LLM
— its scoring is fully deterministic. The Anthropic dependency applies only to the employee-facing
conversational `/chat` surface.

## Roles

- **Clinic / hospital = data controller** (encoded in the clinic consent copy).
- **This platform = data processor.**
- The employer tenant is **structurally barred** from any individual PHI (Postgres RLS firewall); it
  sees only k-anonymised aggregates.

## Transport & at-rest

- TLS in transit everywhere; the DB connection is **always encrypted**. Certificate-chain
  verification is **opt-in**: managed poolers (Supabase Supavisor, Railway) present a cert that does not
  chain to a public root, so verify-by-default is infeasible there. Harden by pinning the host CA via
  `PGSSL_CA` (implies verification), or `PGSSL_STRICT=1` where the endpoint is publicly trusted. Absent
  those, the connection is encrypted-but-unverified and the API logs a startup warning. (Revisits audit
  H1: the original "verify by default" bricked the Supabase-pooler deploy.)
- Encryption at rest is provided by Supabase managed Postgres.
