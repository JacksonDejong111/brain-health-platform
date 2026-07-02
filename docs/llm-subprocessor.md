# LLM sub-processor posture (Anthropic) — `/chat` only

> Status: RELEASE BLOCKER for the employee `/chat` surface, pending a signed BAA + Zero-Data-Retention
> + EU routing with Anthropic. This documents the exposure and the required controls (audit H6).

## The exposure

The employee-facing conversational triage front door (`POST /chat`) sends the running conversation to
the Anthropic Messages API to (a) elicit structured intake and (b) phrase the engine's result in plain
language. Those conversation turns are **health data** — the same turns are persisted as firewalled PHI
(`chat_transcripts`). Sending them to Anthropic is therefore a **disclosure of PHI to a sub-processor**.

A second Anthropic call per non-stopped turn is made by the LLM safety classifier (belt-and-suspenders
detection); it receives the same conversation content.

**Scope:** this applies ONLY to the employee `/chat` surface. The clinical product (`/clinic` +
`/screen`) is fully deterministic and sends **nothing** to any LLM.

## Required controls before enabling `/chat` in production

1. **BAA** (HIPAA Business Associate Agreement) with Anthropic covering the account/keys used.
2. **Zero-Data-Retention (ZDR)** on the account, so prompts/completions are not retained for training or
   abuse-monitoring beyond processing.
3. **EU routing** for the API, consistent with `docs/data-residency.md`, or an approved transfer
   mechanism (SCCs) documented.
4. **Sub-processor disclosure**: list Anthropic in the DPA sub-processor register given to the hospital.
5. Consider **redaction** of directly-identifying fields before egress (the flow already avoids sending
   names — no name is collected — but review free-text turns).

## Operational note

`/chat` is only mounted when `ANTHROPIC_API_KEY` is set (`server.ts`). Until the controls above are in
place, leave `ANTHROPIC_API_KEY` unset in any environment holding real PHI — the rest of the platform
(the clinical product) runs without it.

## Model

Current model: `claude-sonnet-4-6` (`services/api/conversation/src/anthropic-client.ts`). The LLM is
I/O only — it never sets a risk tier or scores the cognitive task (audit H2); the deterministic engine
owns every decision.
