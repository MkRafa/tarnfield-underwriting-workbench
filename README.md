# Tarnfield Underwriting Workbench

A fictional commercial property and general liability intake prototype for the Lyzr challenge. The workbench takes broker PDFs and spreadsheets through source-linked agent preparation, assistant verification, and one human decision per submission.

The project has an [owner-only hosted preview](https://tarnfield-underwriting-workbench.olivehazel512.chatgpt.site). Hosted model calls require a funded OpenAI API key configured as a Sites secret. Reviewer access is managed separately from this private repository.

## Try the workflow

1. Open **Harborline Supply Co.** in the submission queue as **Assistant · Nora Bennett**. Run preparation. The application and schedule cite $9.8M and $10.4M for the same values. Property shows a quote blocker while GL stays visible in the same case.
2. Read the broker follow-up draft, log the simulated outreach, and add the sample broker reply. Run preparation again. Under **Total insured value**, verify **10400000** against **Broker-confirmation.pdf, Page 1** and record why you selected it.
3. Prepare the recommendation again and mark the case ready. Switch to **Underwriter · Jamie Chen**. Record **Refer** and explain that the verified value exceeds standard authority. Open the audit trail to inspect the documents, recommendation, decision and actor.
4. Open **Ridgeway Components LLC** to verify the inclusive $10M quote boundary. Open **Cedar Point Distribution** to see the documented synthetic state exclusion and record a human decline.
5. Use **Sample packets** to start a fresh copy or download actual PDFs and XLSX files and upload a new packet. **Summit Assembly Works** exercises an appetite exception below $10M. **Northline Consulting Group** is a GL-only example.

## Local setup

Requires Node 22.13 or later. The local server uses SQLite. The Cloudflare Worker uses D1 and the same schema and routes.

```sh
npm ci
cp .env.example .env
npm run dev
```

Set **OPENAI_API_KEY** in the ignored `.env` for OpenAI Responses with Structured Outputs. The optional `OPENAI_MODEL` defaults to `gpt-4.1-mini`. A funded API project is required. For local Ollama, leave `OPENAI_API_KEY` empty, set `OLLAMA_BASE_URL=http://127.0.0.1:11434` and `OLLAMA_MODEL=qwen2.5:7b`, and ensure that model is installed. Open `http://127.0.0.1:4317`.

For hosting, configure the OpenAI key as a server-side secret, connect the Worker’s `DB` D1 binding and apply the migration in `drizzle/`. A durable session signing key is created in the database if `SESSION_SECRET` is unset. Set `DEMO_CODE` for a reviewer access gate on a public synthetic deployment. The two named review identities are fixed demonstration personas inside the same browser workspace. Full production identity and authority delegation are outside this scope.

## Agents and rule checks

- **Evidence agent.** Reads PDF page text and XLSX cells through a real model call and returns typed facts and evidence IDs. The application checks citations against the parsed packet and detects comparable, explicitly labeled total-value disagreements. Both source values remain visible.
- **Preparation agent.** Explains the rule result and evidence, and drafts a broker follow-up when helpful. It runs as a separate model call. The recommendation’s disposition comes from deterministic checks.
- **Decision endpoint.** The selected human role, packet version, structured rule results and reason are verified on the server. Each human decision pins the recommendation, rule version and evidence available at the time. The timeline persists document additions, verification, model runs, simulated broker follow-up, policy handoff and disposition.

## Client facts and prototype assumptions

- Dana confirmed that in-appetite property is within standard quote authority up to **$10M total insured value**, inclusive. Values above the limit and guide exceptions at any value require human referral.
- The guide’s example state, industry and building rules are synthetic. Florida is the documented example of a hard exclusion. A verified hard exclusion with no referral trigger can support a human decline. Referral requirements take precedence.
- Material gaps involving value and eligibility block the combined quote path. Other missing building details and claims history are review flags unless a rule requires the fact. Missing claims history means unknown.
- Property and GL evidence remain in one submission. A material quote blocker on either line holds the combined quote. Referral and all recorded actions remain visible in the same history.
- Inbox, broker replies and policy-system handoff are simulated. Files and people are fictional. Supported files are selectable-text PDFs and XLSX, limited to eight files per packet and 768 KB per file. Pricing, binding, live broker email, broad OCR and production policy integration are beyond this demo.
- The brief’s three-working-day response baseline describes the client’s current process. Synthetic rehearsals check preparation and rule behavior. They do not estimate production broker turnaround.

## Verify

```sh
npm test
node scripts/rehearse.mjs --all
```

The regression suite uses a controlled test provider to check server behavior without credentials. The rehearsal calls the running application and uses its configured real model. It uploads the mixed packet, confirms the updated value and verifies quote, decline, referral, role enforcement, and the persisted decision record. Use `REHEARSAL_URL` and, if configured, `REHEARSAL_CODE` to check a deployed copy. `fixtures/expected.json` records known input values.

The local rehearsal verified a combined referral at $10.4M, a quote at exactly $10M, a $4M synthetic hard decline, and a below-limit guide exception referral with Qwen 2.5 7B. The four automated regression tests passed.
