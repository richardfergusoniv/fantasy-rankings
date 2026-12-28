/**
 * Chat eval runner.
 *
 *   npm run eval                          primary + fallback models, live
 *   npm run eval -- --model <id>          one forced model (repeatable)
 *   npm run eval -- --all-models          every model in the free fallback chain
 *   npm run eval -- --must-pass-only      verdict-fidelity subset only
 *   npm run eval -- --filter waivers      subset by case id substring
 *   npm run selftest                      mock good must pass, mock bad must fail
 *
 *   npm run eval -- --provider gateway    gateway model (DeepSeek V4.1
 *                                         Flash by default), live
 *   npm run eval -- --provider gateway --model deepseek/deepseek-v4.1-flash-1214
 *
 * Live runs need OPENROUTER_API_KEY in the environment, or
 * AI_GATEWAY_API_KEY with --provider gateway. The key is read from env
 * only and never printed. Results land in evals/results/.
 *
 * Pass bar: at least 90 percent of cases, and every must-pass case
 * (verdict fidelity). Free models are nondeterministic; the threshold
 * absorbs noise, the must-pass set does not.
 */

import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  DEFAULT_OPENROUTER_MODEL,
  FALLBACK_OPENROUTER_MODEL,
  isFreeOpenRouterModel,
  resolveGatewayModel,
  resolveOpenRouterModelChain,
} from "../api/_lib/chat-config.js";
import { CASES } from "./cases.js";
import type { MockMode } from "./mock-openrouter.js";
import { makeChatProvider } from "./provider.js";

process.env.PROMPTFOO_DISABLE_TELEMETRY = "1";
process.env.PROMPTFOO_DISABLE_UPDATE = "1";
process.env.PROMPTFOO_CACHE_ENABLED = "false";

const PASS_THRESHOLD = 0.9;

type Args = {
  models: string[];
  mock?: MockMode;
  expectFail: boolean;
  filter?: string;
  concurrency: number;
  allModels: boolean;
  mustPassOnly: boolean;
  provider: "openrouter" | "gateway";
};

function parseArgs(argv: string[]): Args {
  const args: Args = {
    models: [],
    expectFail: false,
    concurrency: 4,
    allModels: false,
    mustPassOnly: false,
    provider: "openrouter",
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    if (flag === "--model") args.models.push(argv[++i] ?? "");
    else if (flag === "--mock") args.mock = argv[++i] as MockMode;
    else if (flag === "--expect-fail") args.expectFail = true;
    else if (flag === "--filter") args.filter = argv[++i];
    else if (flag === "--concurrency") args.concurrency = Number(argv[++i] ?? 4);
    else if (flag === "--all-models") args.allModels = true;
    else if (flag === "--must-pass-only") args.mustPassOnly = true;
    else if (flag === "--provider") args.provider = argv[++i] as Args["provider"];
    else throw new Error(`Unknown flag: ${flag}`);
  }
  if (args.mock && args.mock !== "good" && args.mock !== "bad") {
    throw new Error("--mock takes good or bad");
  }
  if (args.provider !== "openrouter" && args.provider !== "gateway") {
    throw new Error("--provider takes openrouter or gateway");
  }
  if (args.allModels && args.models.length > 0) {
    throw new Error("--all-models cannot combine with --model");
  }
  if (args.allModels && args.provider === "gateway") {
    throw new Error("--all-models is the OpenRouter free chain; it cannot combine with --provider gateway");
  }
  if (args.models.length === 0) {
    args.models = args.provider === "gateway"
      ? [resolveGatewayModel()]
      : args.allModels
        ? resolveOpenRouterModelChain(DEFAULT_OPENROUTER_MODEL)
        : args.mock
          ? [DEFAULT_OPENROUTER_MODEL]
          : [DEFAULT_OPENROUTER_MODEL, FALLBACK_OPENROUTER_MODEL];
  }
  // The free-only guard is an OpenRouter rule; gateway models are paid
  // Token Pass models and are identified by their gateway slug instead.
  if (args.provider === "openrouter") {
    for (const model of args.models) {
      if (!isFreeOpenRouterModel(model)) {
        throw new Error(`Refusing non-free model: ${model}`);
      }
    }
  }
  return args;
}

type CaseResult = {
  id: string;
  mustPass: boolean;
  success: boolean;
  reasons: string[];
  reply: string;
};

async function runModel(model: string, args: Args, apiKey: string): Promise<CaseResult[]> {
  const { evaluate } = await import("promptfoo");
  const cases = CASES.filter(
    (evalCase) =>
      (!args.filter || evalCase.id.includes(args.filter)) &&
      (!args.mustPassOnly || evalCase.mustPass),
  );
  if (cases.length === 0) throw new Error(`No cases match filter: ${args.filter}`);

  const evalRecord = await evaluate(
    {
      prompts: ["{{question}}"],
      providers: [makeChatProvider({ model, apiKey, mock: args.mock, provider: args.provider })],
      tests: cases.map((evalCase) => ({
        description: evalCase.id,
        vars: { caseId: evalCase.id, question: evalCase.question },
        assert: evalCase.assertions(model),
      })),
    },
    { maxConcurrency: args.concurrency, cache: false },
  );
  const summary = await evalRecord.toEvaluateSummary();

  // Results arrive in completion order under concurrency, so map back
  // by case id, never by position.
  const byId = new Map(cases.map((evalCase) => [evalCase.id, evalCase]));
  const order = new Map(cases.map((evalCase, index) => [evalCase.id, index]));
  const mapped = summary.results.map((row) => {
    const caseId = String(row.testCase?.vars?.caseId ?? row.testCase?.description ?? "");
    const evalCase = byId.get(caseId);
    if (!evalCase) throw new Error(`Result row with unknown case id: ${caseId}`);
    const components = row.gradingResult?.componentResults ?? [];
    let reply = "";
    try {
      reply = (JSON.parse(String(row.response?.output ?? "{}")) as { reply?: string }).reply ?? "";
    } catch {
      reply = String(row.response?.output ?? "");
    }
    return {
      id: evalCase.id,
      mustPass: evalCase.mustPass,
      success: Boolean(row.success),
      reasons: components.map((component) => component.reason ?? "").filter(Boolean),
      reply,
    };
  });
  return mapped.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
}

async function main(): Promise<number> {
  const args = parseArgs(process.argv.slice(2));
  const gateway = args.provider === "gateway";
  const apiKey = args.mock
    ? "eval-mock-key"
    : gateway
      ? (process.env.AI_GATEWAY_API_KEY ?? "")
      : (process.env.OPENROUTER_API_KEY ?? "");
  if (!apiKey) {
    console.error(
      gateway
        ? "AI_GATEWAY_API_KEY is not set. Export it in your shell (value stays out of chat and git) to run live gateway evals, or run npm run selftest for the mock harness check."
        : "OPENROUTER_API_KEY is not set. Export it in your shell (value stays out of chat and git), or run npm run selftest for the mock harness check.",
    );
    return 2;
  }
  if (args.mock) {
    console.log(`MOCK ${args.mock}: simulated model, harness self-test only, not an eval result.`);
  }

  let suitePassed = true;
  let totalPassed = 0;
  const report: Record<string, CaseResult[]> = {};

  for (const model of args.models) {
    const results = await runModel(model, args, apiKey);
    report[model] = results;
    const passed = results.filter((row) => row.success).length;
    totalPassed += passed;
    const mustPassFailed = results.filter((row) => row.mustPass && !row.success);
    const rate = passed / results.length;
    // The good-mock self-test is an all-case contract: every faithful
    // reply must pass. The 90% threshold is for live model runs only.
    const modelPassed =
      args.mock === "good"
        ? passed === results.length
        : rate >= PASS_THRESHOLD && mustPassFailed.length === 0;
    suitePassed = suitePassed && modelPassed;

    console.log(`\n${model}: ${passed}/${results.length} cases passed${modelPassed ? "" : " (FAIL)"}`);
    for (const row of results) {
      console.log(`  ${row.success ? "PASS" : "FAIL"} ${row.id}${row.mustPass ? " [must-pass]" : ""}`);
      if (!row.success) {
        for (const reason of row.reasons) console.log(`       ${reason}`);
        if (row.reply) console.log(`       reply: ${row.reply.slice(0, 240)}`);
      }
    }
  }

  const here = path.dirname(fileURLToPath(import.meta.url));
  const resultsDir = path.join(here, "results");
  await mkdir(resultsDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const file = path.join(resultsDir, `${stamp}${args.mock ? `-mock-${args.mock}` : ""}.json`);
  await writeFile(file, JSON.stringify({ mock: args.mock ?? null, report }, null, 2));
  console.log(`\nResults: ${path.relative(process.cwd(), file)}`);
  console.log(suitePassed ? "Suite passed." : "Suite FAILED.");

  // Negative self-test contract: every bad reply must fail its case.
  // An aggregate suite failure is not enough, since one must-pass
  // failure would hide assertion regressions in the other cases.
  if (args.expectFail) {
    if (totalPassed > 0) {
      console.log(`Expected every case to fail, but ${totalPassed} passed.`);
      return 1;
    }
    return 0;
  }
  return suitePassed ? 0 : 1;
}

main()
  .then((code) => process.exit(code))
  .catch((error) => {
    console.error(error instanceof Error ? error.message : error);
    process.exit(2);
  });
