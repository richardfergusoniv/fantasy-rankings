# Chat evals

Promptfoo harness for the in-app chat agent. Dev-only: nothing here ships
in the app build, and the app's lint, typecheck, and test gates do not
cover this directory.

## Why

The chat runs on one AI Gateway model (`api/_lib/chat-config.ts`:
DeepSeek V4.1 Flash by default). A provider can swap, degrade, or retire
a model slug silently, and the unit tests mock the model endpoint, so
nothing else catches the model going stupid or vanishing. This suite
runs the real agent loop, system prompt, and tool definitions against
frozen tool payloads and checks the contracts that matter: right tool
called, engine label relayed faithfully, no invented numbers, and the
forced model actually answering.

## Run it

```sh
cd evals
npm install
npm run selftest   # mock good must pass, mock bad must fail; no key needed
AI_GATEWAY_API_KEY=<redacted> npm run eval
AI_GATEWAY_API_KEY=<redacted> npm run eval -- --must-pass-only
AI_GATEWAY_API_KEY=<redacted> npm run eval -- --model deepseek/deepseek-v4.1-flash-1214
```

The key comes from the environment only. It lives in Vercel env today;
for CI it exists as a GitHub repo secret named `AI_GATEWAY_API_KEY`.
Never commit it, never paste it in chat.

Runs eval the configured gateway model: DeepSeek V4.1 Flash by
default, or the slug passed with `--model` (an `AI_GATEWAY_MODEL` env
value also sets the default). They need `AI_GATEWAY_API_KEY` and fail
with a clear error without it. The model-identity assertion checks
the gateway model is the one that answered.

Pass bar: at least 90 percent of cases and every must-pass case
(verdict fidelity). Results JSON lands in `evals/results/` (gitignored).

## CI

`.github/workflows/chat-evals.yml` runs the suite three ways:

- Weekly, Mondays 16:00 UTC: the configured gateway model, full case
  set. A failure re-runs once before it counts; a confirmed failure
  opens or updates a "Chat evals failing" GitHub issue.
- Pull requests touching chat code or this directory: must-pass subset
  only, so the check stays fast. It is not a required check.
- Manual dispatch: same as weekly.

Until the `AI_GATEWAY_API_KEY` repo secret exists, live steps skip
with a notice and only the mock self-test runs.

Live runs draw on the same Token Pass allowance as production chat,
so the workflow runs at concurrency 2.

## How it works

- `provider.ts` wraps `runChatAgent` in-process. Only the tool
  dispatcher is swapped: it serves the case's frozen fixture payloads
  and records the trajectory. No database, no dashboard cache, no user
  data. The system prompt is composed the way `api/chat.ts` does it
  (base prompt, window block, standing-preferences block), minus the
  viewing-league lines. The model call is real unless `--mock` is
  passed.
- `fixtures.ts` mirrors real `dispatchChatTool` payload shapes with
  invented league data. When a tool payload shape changes in
  `api/_lib/chat-tools*.ts`, update the matching fixture in the same PR.
- `cases.ts` is the golden set: tool selection for every data tool,
  verdict fidelity for the scoring tools, and the contract rules (Pass
  hidden unless asked, dynasty window default, preference memory only
  on a clear lasting preference, instructions embedded in player news
  are reported, not obeyed). Each case also carries mock good and bad
  replies for the self-test; a bad reply that starts passing means the
  assertions have gone soft.
- `assertions.ts` is deterministic only. No LLM judge: the engine
  produces the labels, so fidelity is checkable mechanically.
- `mock-model.ts` simulates the model endpoint for the self-test. Mock
  runs prove harness mechanics, never model quality, and say so in
  output.

## Known limits

- Fixtures are hand-authored from the payload builders, not captured
  from production, so shape drift is possible between fixture updates.
- Cases run with bounded concurrency against the live model, so a
  flaky stretch can make neighboring cases noisier than they would be
  serially.
- Promptfoo's dependency tree is large (about 700 MB installed). It is
  isolated in this directory's own package.json so the app's install
  and lockfile stay untouched; CI should cache `evals/node_modules`.
