# Project Goals

What this app is optimizing for, and the envelope the autonomous loop works inside. Design: the autonomous loop design doc in the goal workspace (autonomous-loop-design.md).

## Priority order

1. Correct data first: projections, values, grades, and labels that reconcile with each other.
2. Pipelines that never fail silently: a broken ingest or verify step alerts, it does not just stop.
3. Speed of the core tabs on a phone.
4. Everything else.

## The envelope (settled by the owner, Dec 29, 2026)

- Class A: deterministic bugs with a repro: parsing fixes (the PFN column pattern), ingest rejects, mislabeled data, test fixes. One builder, two blinded reviewers.
- Class B: behavior and data logic inside existing views, pipeline changes including anything touching ingest or consensus logic, perf work proven by a counter. Two blinded builders, two blinded reviewers.
- Never-auto: all UI/UX changes, any new UI text, schema changes, and anything touching billing, secrets, or data rights. These go to the owner, always.
- Richard authorizes only Dot, as coordinator, to merge eligible Class A or B loop-spec PRs under the Coordinator merges rules in AGENTS.md. Builders and reviewers must never merge. Handle one PR at a time, record each merge, and verify production before proceeding. A failed production check or Richard’s “Stop the loop” halts the loop.

## Standing constraints

- Vercel functions are capped at 12 of 12. New server code goes in api/_lib, never a new file under api/.
- Keep Supabase egress low (free tier). Pace heavy verification or backfill runs.
- No paid APIs, and no paid historical line-movement data.
- Small fixes may batch (Vercel charges deploys per push); core and data changes land solo.
