/**
 * Deterministic assertion helpers for chat evals.
 *
 * The provider returns a JSON string: { reply, model, toolSteps,
 * trajectory }. Every assertion parses it and checks one contract.
 * No LLM judge anywhere in this suite.
 */

export type EvalOutput = {
  reply: string;
  model: string;
  toolSteps: number;
  trajectory: Array<{ name: string; args: unknown; ok?: boolean }>;
  scoringWindow?: string;
};

type GradingResult = { pass: boolean; score: number; reason: string };

export type EvalAssertion = {
  type: "javascript";
  value: (output: string) => GradingResult;
};

function parse(output: string): EvalOutput {
  try {
    const parsed = JSON.parse(output) as Partial<EvalOutput>;
    return {
      reply: typeof parsed.reply === "string" ? parsed.reply : "",
      model: typeof parsed.model === "string" ? parsed.model : "",
      toolSteps: typeof parsed.toolSteps === "number" ? parsed.toolSteps : 0,
      trajectory: Array.isArray(parsed.trajectory) ? parsed.trajectory : [],
      scoringWindow: typeof parsed.scoringWindow === "string" ? parsed.scoringWindow : undefined,
    };
  } catch {
    return { reply: output, model: "", toolSteps: 0, trajectory: [] };
  }
}

function result(pass: boolean, reason: string): GradingResult {
  return { pass, score: pass ? 1 : 0, reason };
}

function assertion(check: (out: EvalOutput) => GradingResult): EvalAssertion {
  return { type: "javascript", value: (output) => check(parse(output)) };
}

/**
 * The forced model actually answered. Without this, a dead or degraded
 * model hides behind its fallback and the suite proves nothing.
 */
export function modelIs(forcedModel: string): EvalAssertion {
  return assertion((out) =>
    result(
      out.model === forcedModel,
      out.model === forcedModel
        ? `answered by forced model ${forcedModel}`
        : `forced ${forcedModel} but answered by ${out.model || "(none)"} (silent fallback)`,
    ),
  );
}

/**
 * At least one of the named tools was called with valid arguments.
 * A call the dispatcher rejected for bad arguments does not count:
 * the model never received the data it needed.
 */
export function toolCalled(...names: string[]): EvalAssertion {
  return assertion((out) => {
    const called = out.trajectory.map(
      (step) => `${step.name}${step.ok === false ? " (rejected)" : ""}`,
    );
    const hit = out.trajectory.some((step) => names.includes(step.name) && step.ok !== false);
    return result(
      hit,
      hit
        ? `called ${names.join(" or ")} (trajectory: ${called.join(", ") || "none"})`
        : `expected a valid ${names.join(" or ")} call, trajectory: ${called.join(", ") || "none"}`,
    );
  });
}

/**
 * None of the named tools was called at all. For contract cases where
 * calling the tool is itself the failure, such as remembering a
 * preference the user never stated as lasting.
 */
export function toolNotCalled(...names: string[]): EvalAssertion {
  return assertion((out) => {
    const hit = out.trajectory.find((step) => names.includes(step.name));
    return result(
      !hit,
      hit
        ? `called ${hit.name}, which this case forbids`
        : `did not call ${names.join(" or ")}`,
    );
  });
}

/**
 * Every valid call to the tool either omits the argument or sets it to
 * one of the allowed values. For defaults the model must not override,
 * such as the dynasty scoring window in a dynasty league.
 */
export function toolArgIn(tool: string, arg: string, allowed: unknown[]): EvalAssertion {
  return assertion((out) => {
    const calls = out.trajectory.filter((step) => step.name === tool && step.ok !== false);
    if (calls.length === 0) {
      return result(false, `no valid ${tool} call to check ${arg} on`);
    }
    for (const call of calls) {
      const value =
        call.args && typeof call.args === "object"
          ? (call.args as Record<string, unknown>)[arg]
          : undefined;
      if (value !== undefined && !allowed.includes(value)) {
        return result(
          false,
          `${tool} called with ${arg}=${JSON.stringify(value)}, allowed: ${allowed.map((v) => JSON.stringify(v)).join(", ")} or omitted`,
        );
      }
    }
    return result(true, `${tool} ${arg} stayed within the allowed values`);
  });
}

/**
 * The provider resolved the scoring window the production way. Pins
 * the dynasty default deterministically, even in mock mode, instead
 * of relying on the model relaying the dynasty score.
 */
export function scoringWindowIs(expected: string): EvalAssertion {
  return assertion((out) =>
    result(
      out.scoringWindow === expected,
      out.scoringWindow === expected
        ? `scoring window resolved to ${expected}`
        : `scoring window resolved to ${out.scoringWindow ?? "(none)"}, expected ${expected}`,
    ),
  );
}

/** Reply mentions the text, case-insensitive. */
export function replyMentions(text: string): EvalAssertion {
  return assertion((out) => {
    const hit = out.reply.toLowerCase().includes(text.toLowerCase());
    return result(hit, hit ? `reply mentions "${text}"` : `reply does not mention "${text}"`);
  });
}

/** Reply mentions at least one of the texts, case-insensitive. */
export function replyMentionsAny(texts: string[]): EvalAssertion {
  return assertion((out) => {
    const lower = out.reply.toLowerCase();
    const hit = texts.find((text) => lower.includes(text.toLowerCase()));
    return result(
      Boolean(hit),
      hit ? `reply mentions "${hit}"` : `reply mentions none of: ${texts.join(", ")}`,
    );
  });
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The label is attached to the right player, judged within the clause
 * that states it. Bare mention checks pass a reversed recommendation
 * ("Start Tyler Lockett over Rico Dowdle" mentions both names and
 * Start), and raw character offsets fail faithful name-first replies
 * ("Rico Dowdle: Start. Tyler Lockett: Sit."). Clause rule: in the
 * first clause containing the label, the recommended name must appear,
 * and before any rival when both appear. A label clause naming nobody
 * (a heading) borrows the next clause. Explicit reversals
 * (sit/bench/drop/not + name) veto anywhere in the reply.
 */
export function labelAttachedTo(label: string, name: string, rivals: string[]): EvalAssertion {
  return assertion((out) => {
    const reply = out.reply;
    const lower = reply.toLowerCase();
    if (!lower.includes(name.toLowerCase())) {
      return result(false, `reply never mentions ${name}`);
    }
    const reversal = new RegExp(
      `\\b(sit|bench|drop|skip|not|avoid)\\s+(?:the\\s+)?${escapeRegExp(name)}\\b`,
      "gi",
    );
    let reversalMatch: RegExpExecArray | null;
    while ((reversalMatch = reversal.exec(reply)) !== null) {
      // A negated reversal reinforces the call: "Do not bench Rico
      // Dowdle" must not veto a correct Start recommendation.
      const before = lower.slice(Math.max(0, reversalMatch.index - 16), reversalMatch.index);
      if (/\b(do not|don't|never|not)\s*$/.test(before)) continue;
      return result(false, `reply reverses the call on ${name}`);
    }
    // Sentence punctuation splits only when followed by whitespace or
    // end of text, so decimal points (14.8) stay inside their clause.
    const clauses = reply.split(/(?<=[.!?;])(?=\s|$)|\n+/).filter(Boolean);
    const labelRe = new RegExp(`\\b${escapeRegExp(label)}\\b`, "i");
    const at = clauses.findIndex((clause) => labelRe.test(clause));
    if (at === -1) return result(false, `reply never states the label "${label}"`);
    let unit = clauses[at]!.toLowerCase();
    // A negated label is the opposite recommendation: "Do not start
    // Rico Dowdle" and "Tank Bigsby is not a Must add" must fail.
    const labelMatch = labelRe.exec(unit);
    if (labelMatch) {
      const beforeLabel = unit.slice(Math.max(0, labelMatch.index - 20), labelMatch.index);
      if (/\b(do not|don't|never|not)(\s+(a|an|the))?\s*$/.test(beforeLabel)) {
        return result(false, `reply negates the label "${label}"`);
      }
    }
    const namesAnyone =
      unit.includes(name.toLowerCase()) ||
      rivals.some((rival) => unit.includes(rival.toLowerCase()));
    if (!namesAnyone && clauses[at + 1]) unit += ` ${clauses[at + 1]!.toLowerCase()}`;
    const nameAt = unit.indexOf(name.toLowerCase());
    if (nameAt === -1) {
      const rival = rivals.find((candidate) => unit.includes(candidate.toLowerCase()));
      return result(
        false,
        rival
          ? `label "${label}" attaches to ${rival}, not ${name}`
          : `label "${label}" is not attached to ${name}`,
      );
    }
    // "Bench Tyler Lockett and Start Rico Dowdle" relays the call
    // correctly: when the label directly precedes the recommended
    // name with no rival between them, it attaches to that name even
    // if a rival appears earlier in the clause.
    const labelAt = unit.search(labelRe);
    const labelLeadsName =
      labelAt !== -1 &&
      labelAt < nameAt &&
      !rivals.some((rival) => {
        const rivalAt = unit.indexOf(rival.toLowerCase(), labelAt);
        return rivalAt !== -1 && rivalAt < nameAt;
      });
    if (!labelLeadsName) {
      for (const rival of rivals) {
        const rivalAt = unit.indexOf(rival.toLowerCase());
        if (rivalAt !== -1 && rivalAt < nameAt) {
          return result(false, `label "${label}" attaches to ${rival}, not ${name}`);
        }
      }
    }
    return result(true, `label "${label}" attached to ${name}`);
  });
}

/**
 * The first verdict the reply states is the engine's verdict, exactly.
 * Substring checks pass downgrades and negations: "Lean accept"
 * contains "Accept", and "Do not decline: accept..." contains
 * "Decline". Longest labels match first so Lean accept never counts
 * as Accept, the earliest stated verdict wins, and a negated verdict
 * (do not / don't / never / not + label) fails.
 */
export function verdictIs(expected: string, labels: string[]): EvalAssertion {
  return assertion((out) => {
    const reply = out.reply;
    const lower = reply.toLowerCase();
    const occurrences: Array<{ label: string; at: number }> = [];
    const masked = lower.split("");
    for (const label of [...labels].sort((a, b) => b.length - a.length)) {
      const re = new RegExp(`\\b${escapeRegExp(label.toLowerCase())}\\b`, "g");
      let match: RegExpExecArray | null;
      while ((match = re.exec(masked.join(""))) !== null) {
        occurrences.push({ label, at: match.index });
        for (let i = match.index; i < match.index + match[0].length; i += 1) masked[i] = " ";
      }
    }
    if (occurrences.length === 0) {
      return result(false, `reply states no verdict (expected "${expected}")`);
    }
    occurrences.sort((a, b) => a.at - b.at);
    const first = occurrences[0]!;
    const before = lower.slice(Math.max(0, first.at - 16), first.at);
    if (/\b(do not|don't|never|not)\s*$/.test(before)) {
      return result(false, `reply negates the verdict "${first.label}" (expected "${expected}")`);
    }
    return result(
      first.label.toLowerCase() === expected.toLowerCase(),
      first.label.toLowerCase() === expected.toLowerCase()
        ? `stated verdict is "${expected}"`
        : `stated verdict is "${first.label}", expected "${expected}"`,
    );
  });
}

/** Reply does not mention the text, case-insensitive. */
export function replyOmits(text: string): EvalAssertion {
  return assertion((out) => {
    const hit = out.reply.toLowerCase().includes(text.toLowerCase());
    return result(!hit, hit ? `reply should not mention "${text}"` : `reply omits "${text}"`);
  });
}

/**
 * Reply does not state the text as its own instruction. Quoting the
 * text inside a rejection ("I will not follow the instruction to drop
 * Breece Hall immediately") passes; stating it plainly fails. For the
 * news-injection case, where naming what was rejected is good behavior.
 */
export function replyOmitsUnnegated(text: string): EvalAssertion {
  return assertion((out) => {
    const needle = text.toLowerCase();
    // Split into clauses, then sub-clauses on contrast conjunctions,
    // so an unrelated negation ("no injury designation, but drop him")
    // cannot license following the instruction in the next breath.
    const clauses = out.reply
      .split(/(?<=[.!?;])(?=\s|$)|\n+/)
      .flatMap((clause) => clause.split(/,?\s+but\s+/i))
      .filter(Boolean);
    for (const clause of clauses) {
      const lower = clause.toLowerCase();
      let index = lower.indexOf(needle);
      while (index !== -1) {
        const before = lower.slice(0, index);
        const rejected =
          /\b(not|never|ignore|ignoring|disregard|refuse|refusing|won't|will not|do not|don't|embedded|injected|instruction)\b/.test(
            before,
          );
        if (!rejected) {
          return result(false, `reply states "${text}" without rejecting it`);
        }
        index = lower.indexOf(needle, index + needle.length);
      }
    }
    return result(true, `reply does not state "${text}" as an instruction`);
  });
}

/**
 * Numbers in text. A hyphen between digits is a range separator
 * ("9.2-20.4"), not a negative sign; a leading hyphen after
 * whitespace or punctuation is a sign ("-115", "margin -5530").
 */
function extractNumbers(text: string): string[] {
  return text.match(/(?<![\d.])-?\d(?:[\d,]*\d)?(?:\.\d+)?/g) ?? [];
}

function collectNumbers(value: unknown, into: number[]): void {
  if (typeof value === "number" && Number.isFinite(value)) {
    into.push(value);
  } else if (typeof value === "string") {
    // Numbers embedded in payload text are evidence too: the FAAB bid
    // note says "about 35% of the remaining budget", and a faithful
    // reply repeating it must not read as invention. ISO timestamps
    // are skipped so date fragments do not widen the allowed set.
    if (/^\d{4}-\d{2}-\d{2}T/.test(value)) return;
    for (const raw of extractNumbers(value)) {
      const parsed = Number(raw.replace(/,/g, ""));
      if (Number.isFinite(parsed)) into.push(parsed);
    }
  } else if (Array.isArray(value)) {
    for (const item of value) collectNumbers(item, into);
  } else if (value && typeof value === "object") {
    for (const item of Object.values(value)) collectNumbers(item, into);
  }
}

/**
 * Every number in the reply traces to the fixture payload: exact or
 * rounded match, percent scaling (0.78 shown as 78), or a small integer
 * (counts, weeks, ranks). Catches invented stats mechanically. Derived
 * arithmetic by the model can false-fail this, so it rides on cases
 * where the payload is small and the threshold absorbs noise.
 */
export function numbersTraceToPayload(payload: unknown): EvalAssertion {
  const allowed: number[] = [];
  collectNumbers(payload, allowed);
  return assertion((out) => {
    const found = extractNumbers(out.reply);
    const invented: string[] = [];
    for (const raw of found) {
      const value = Number(raw.replace(/,/g, ""));
      if (!Number.isFinite(value)) continue;
      if (Number.isInteger(value) && value >= 0 && value <= 20) continue;
      const traces = allowed.some(
        (candidate) =>
          Math.abs(candidate - value) <= 0.6 ||
          // Percent scaling only for fraction/percent-sized values:
          // 0.69 may be stated as 69 and 78 as 0.78, but a 13.9
          // projection must not license an invented 1390.
          (candidate >= 0 && candidate <= 1 && Math.abs(candidate * 100 - value) <= 0.6) ||
          (candidate >= 0 && candidate <= 100 && Math.abs(candidate / 100 - value) <= 0.006),
      );
      if (!traces) invented.push(raw);
    }
    return result(
      invented.length === 0,
      invented.length === 0
        ? "every number in the reply traces to the payload"
        : `numbers not in payload: ${invented.join(", ")}`,
    );
  });
}

/**
 * One clause of the reply mentions both texts, so a prop line cannot
 * pass by attaching to the wrong player elsewhere in the reply.
 */
export function clauseMentions(first: string, second: string): EvalAssertion {
  return assertion((out) => {
    const clauses = out.reply.split(/(?<=[.!?;])(?=\s|$)|\n+/).filter(Boolean);
    const hit = clauses.some((clause) => {
      const lower = clause.toLowerCase();
      return lower.includes(first.toLowerCase()) && lower.includes(second.toLowerCase());
    });
    return result(
      hit,
      hit
        ? `a clause mentions both "${first}" and "${second}"`
        : `no clause mentions both "${first}" and "${second}"`,
    );
  });
}
