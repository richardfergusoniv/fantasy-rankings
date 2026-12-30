# AGENTS.md

Guidance for external coding agents (Codex, Devin, and similar tools) working in this repository. Read this file and the files under .agents/skills/ before building anything.

## What this app is

Fantasy Rankings is a fantasy football rankings and decision app built for the owner's six Sleeper leagues. It covers rankings, waivers, trades, matchup and league views, a draft center, props and game lines, and an AI chat assistant. The frontend is a React, Vite, and TypeScript single page app deployed on Vercel. The backend is a set of Vercel functions under api/, with shared server code in api/_lib, talking to a Supabase Postgres database through Drizzle ORM.

## How work arrives

Work arrives as GitHub issues.

- Issues labeled loop-spec carry buildable task specs. Each spec includes a falsifiable reproduction: a failing test, a screenshot diff, or a live counter with a current value and a target value. No repro, no build. If a spec's repro no longer reproduces on current main, say so on the issue and stop.
- A loop-spec issue also carries exactly one class label: class-a or class-b. The class decides how the work is built and reviewed (see The envelope).
- Issues labeled judgment are decisions for Richard, the owner, only. Never build them, never open a PR for them, and do not edit their wording.

## The envelope

- Class A: one builder builds the fix, then two blinded reviewers review it independently. Reviewers see the spec and the diff, not the builder's reasoning.
- Class B: two builders build the same spec independently and blind to each other. The better diff wins, judged by repro result, gate results, and diff size. Then two blinded reviewers review the winning diff.
- Reviewers block only on reproduced failures, not on taste.
- Nothing merges without Richard tapping merge himself. Open the PR, get it green, and stop. Never merge, never enable auto-merge.

## Never-auto

The following are never built autonomously, whatever the label says. If a spec appears to require one, stop and leave it for Richard.

- All UI and UX changes: layout, labels, wording, and presentation of any kind.
- Database schema changes and migrations.
- Anything touching billing, payments, or subscriptions.
- Secrets and credentials: never add, rotate, print, or commit them.
- Data rights questions: no new data sources, scrapers, or feeds without Richard deciding the rights question first.

## Build rules

- Install with npm ci. Never run npm install; it drifts the lockfile and has caused mass test failures before.
- Full gates must pass on the final head before a PR is presented: typecheck, lint, the full test suite, and build.
- Vercel functions are capped at 12 of 12. Do not add new files under api/ except inside api/_lib.
- Keep Supabase egress low. The database is on the Free plan with the spend cap on; heavy reads and rebuilds have caused overages before. Prefer cached snapshots over repeated full reads.
- Green and red mean good and bad only. Do not use them as decoration.
- Do not add UI text beyond the minimal labels that are the fix itself. Richard writes the words.
- Check existing code and data before proposing anything new. Do not add paid APIs.
- Read the judgment files in .agents/skills/ before building: design principles, project goals, and empirical research for deciding; code review and perf analysis for shipping.

## Chat caution

The chat system prompt in api/_lib/chat-config.ts was tuned by measurement: it scores 33 of 34 on the gateway eval suite, with all must-pass cases green. Do not edit that prompt, or the chat provider code around it, without re-running the chat-evals workflow afterwards. The eval suite is gateway-only (Vercel AI Gateway, model deepseek/deepseek-v4.1-flash); there is no OpenRouter path anymore.

## Accounts and URLs

- Signed-in checks use the Claude test account, rdfergus15+claude@gmail.com, only. Never sign in as Richard's own account for testing or verification.
- Production: https://fantasy-rankings-rdfergus15.vercel.app
- Alias: https://fantasy-rankings-ten.vercel.app
- Never use fantasy-rankings.vercel.app. That is an unrelated legacy project.
