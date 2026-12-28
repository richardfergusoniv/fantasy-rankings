# Chat evals

Promptfoo harness for the in-app chat agent. Dev-only: nothing here ships
in the app build, and the app's lint, typecheck, and test gates do not
cover this directory.

## Why

The chat runs on a chain of 13 free OpenRouter models
(`api/_lib/chat-config.ts`). Free models rotate, degrade, and disappear
silently, and the unit tests mock OpenRouter, so nothing else catches a
primary model going stupid or vanishing. This suite runs the real agent
loop, system prompt, and tool definitions against frozen tool payloads
and checks the contracts that matter: right tool called, engine label
relayed faithfully, no invented numbers, and the forced model actually
answering instead of silently falling back.

## Run it

```sh
cd evals
npm install
npm run selftest   # mock good must pass, mock bad must fail; no key needed
OPENROUTER_API_KEY=... npm run eval            # primary + fallback, live
OPENROUTER_API_KEY=... npm run eval -- --model liquid/lfm-2.5-2.6b:free
OPENROUTER_API_KEY=... npm run eval -- --filter waivers
AI_GATEWAY_API_KEY=... npm run eval -- --provider gateway
AI_GATEWAY_API_KEY=... npm run eval -- --provider gateway --model deepseek/deepseek-v4.1-flash-1214
```

The key comes from the environment only. It lives in Vercel env today;
for CI it needs to exist as a GitHub repo secret named
`OPENROUTER_API_KEY`. Never commit it, never paste it in chat.

Gateway runs (`--provider gateway`) eval the Vercel AI Gateway model
instead: DeepSeek V4.1 Flash by default, or the slug passed with
`--model` (an `AI_GATEWAY_MODEL` env value also sets the default).
They need `AI_GATEWAY_API_KEY` and fail with a clear error without
it. The agent tries the gateway model first and keeps the OpenRouter
chain behind it, exactly as production does once the gateway key is
set, and the model-identity assertion checks the gateway model is the
one that answered. `--all-models` stays OpenRouter-only: it sweeps
the free chain.

Pass bar: at least 90 percent of cases and every must-pass case
(verdict fidelity). Results JSON lands in `evals/results/` (gitignored).

## CI

`.github/workflows/chat-evals.yml` runs the suite three ways:

- Weekly, Mondays 16:00 UTC: primary plus first fallback model, full
  case set. A failure re-runs once before it counts; a confirmed
  failure opens or updates a "Chat evals failing" GitHub issue.
- Pull requests touching chat code or this directory: must-pass subset
  only, so the check stays fast. It is not a required check.
- Manual dispatch: same as weekly, with an option to also run every
  model in the fallback chain on the must-pass subset.

Until the `OPENROUTER_API_KEY` repo secret exists, live steps skip with
a notice and only the mock self-test runs.

Free-tier quota is the binding constraint. OpenRouter free models
allow about 20 requests per minute and a daily cap that depends on the
account, and production chat shares that quota. The workflow therefore
runs at concurrency 2, and the full-chain sweep is manual-only rather
than weekly: 13 models through even the must-pass subset is a few
hundred requests. Run it when the chain changes or a model is suspected
dead, not on a schedule.

## How it works

- `provider.ts` wraps `runChatAgent` in-process. Only the tool
  dispatcher is swapped: it serves the case's frozen fixture payloads
  and records the trajectory. No database, no dashboard cache, no user
  data. The system prompt is composed the way `api/chat.ts` does it
  (base prompt, window block, standing-preferences block), minus the
  viewing-league lines. The model call is real unless `--mock` is
  passed: OpenRouter by default, or AI Gateway with
  `--provider gateway` (which also pins the gateway off in OpenRouter
  runs, so a shell-exported gateway key cannot hijack a chain eval).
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
- `mock-openrouter.ts` simulates the model for the self-test. Mock runs
  prove harness mechanics, never model quality, and say so in output.

## Known limits

- Fixtures are hand-authored from the payload builders, not captured
  from production, so shape drift is possible between fixture updates.
- Cases run with bounded concurrency against shared module state
  (model cooldowns). The provider resets cooldowns per case and the
  model-identity assertion catches any fallback, but a flaky model can
  still make neighboring cases noisier than they would be serially.
- Promptfoo's dependency tree is large (about 700 MB installed). It is
  isolated in this directory's own package.json so the app's install
  and lockfile stay untouched; CI should cache `evals/node_modules`.
