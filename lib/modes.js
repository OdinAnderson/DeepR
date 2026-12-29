// The three deliberation modes. Each takes a run context and validated input, emits
// progress events as it goes, and returns the payload of the final "complete" event,
// or throws RunFailure with a readable message.
//
// ctx.call(modelId, system, user) resolves to { ok: true, text } or
// { ok: false, kind, message } and never throws; ctx.emit(event) sends one SSE event.

import { getModel, modelName } from "./models.js";
import { clip, parseChairmanReply, parseConvergence, parseMemberReply, stripFence } from "./parse.js";
import * as P from "./prompts.js";
import { MAX_DEBATE_CYCLES } from "./validate.js";

export class RunFailure extends Error {
  constructor(message) {
    super(message);
    this.name = "RunFailure";
  }
}

function modelInfo(id) {
  const m = getModel(id);
  return { model: m.id, modelName: m.name, provider: m.provider, color: m.color };
}

/** How many answers the chairman needs to compare. */
export const COUNCIL_MIN_ANSWERS = 2;

export async function runCouncil(ctx, { question, members, chairman }) {
  const { maxOutputChars, maxStageInputChars } = ctx.cfg;
  ctx.emit({
    type: "start",
    mode: "council",
    members: members.map((id) => ({ id, ...modelInfo(id) })),
    chairman: { id: chairman, ...modelInfo(chairman) },
  });
  ctx.emit({ type: "progress", stage: "members" });

  const results = await Promise.all(
    members.map(async (id, index) => {
      const info = { id, name: modelName(id), provider: getModel(id).provider, color: getModel(id).color };
      const r = await ctx.call(id, P.council.member(), question);
      if (!r.ok) {
        const data = { ...info, error: r.message };
        ctx.emit({ type: "member_error", index, data });
        return data;
      }
      const data = { ...info, ...parseMemberReply(r.text, maxOutputChars) };
      ctx.emit({ type: "member", index, data });
      return data;
    }),
  );

  const answers = results.filter((m) => !m.error);
  if (answers.length < COUNCIL_MIN_ANSWERS) {
    throw new RunFailure(
      `Only ${answers.length} of ${members.length} council members answered; the chairman needs at least ${COUNCIL_MIN_ANSWERS}. Please try again.`,
    );
  }

  ctx.emit({ type: "progress", stage: "chairman" });
  const per = Math.floor(maxStageInputChars / answers.length);
  const fed = answers.map((a) => ({
    name: a.name,
    confidence: a.confidence,
    summary: clip(a.summary, Math.min(600, per)),
    reasoning: clip(a.reasoning, Math.max(200, per - 600)),
  }));
  const r = await ctx.call(chairman, P.council.chairman(), P.council.chairmanInput(question, fed));
  if (!r.ok) throw new RunFailure(`The chairman (${modelName(chairman)}) ${r.message}. Please try again.`);
  const data = { name: "Chairman", ...modelInfo(chairman), ...parseChairmanReply(r.text, maxOutputChars) };
  ctx.emit({ type: "chairman", data });
  return { members: results, chairman: data };
}

const DXO_STAGES = [
  { key: "leadResearcher", role: "lead", label: "Lead Researcher", icon: "🔬", focus: "Primary analysis and synthesis", color: "#8B5CF6" },
  { key: "criticalReviewer", role: "reviewer", label: "Critical Reviewer", icon: "🔍", focus: "Identify gaps and weaknesses", color: "#EF4444" },
  { key: "domainExpert", role: "expert", label: "Domain Expert", icon: "📚", focus: "Deep domain knowledge", color: "#3B82F6" },
  { key: "dataAnalyst", role: "analyst", label: "Data Analyst", icon: "📊", focus: "Quantitative reasoning", color: "#10B981" },
  { key: "finalDecision", role: "final", label: "Final Decision", icon: "✨", focus: "Synthesized recommendation", color: "#F59E0B" },
];

export async function runDxo(ctx, { question, roles }) {
  const { maxOutputChars, maxStageInputChars } = ctx.cfg;
  ctx.emit({
    type: "start",
    mode: "dxo",
    stages: DXO_STAGES.map((s) => ({ key: s.key, role: s.label, ...modelInfo(roles[s.role]) })),
  });
  const results = {};
  const context = []; // { label, text } of earlier successful stages

  for (const stage of DXO_STAGES) {
    const id = roles[stage.role];
    ctx.emit({ type: "progress", stage: stage.key });
    const per = context.length ? Math.floor(maxStageInputChars / context.length) : 0;
    const input = P.dxo.input(
      question,
      context.map((c) => ({ label: c.label, text: clip(c.text, per) })),
    );
    const r = await ctx.call(id, P.dxo[stage.role](), input);
    const base = { role: stage.label, icon: stage.icon, focus: stage.focus, color: stage.color, ...modelInfo(id) };
    if (!r.ok) {
      if (stage.role === "lead") {
        throw new RunFailure(`The Lead Researcher (${modelName(id)}) ${r.message}, so the team had nothing to build on. Please try again.`);
      }
      if (stage.role === "final") {
        throw new RunFailure(`The Final Decision model (${modelName(id)}) ${r.message}. Please try again.`);
      }
      const data = { ...base, error: r.message };
      results[stage.key] = data;
      ctx.emit({ type: "role_error", key: stage.key, data });
      context.push({ label: stage.label, text: "(No input: this team member did not respond.)" });
      continue;
    }
    const content = clip(stripFence(r.text), maxOutputChars);
    const data = { ...base, content };
    if (stage.role === "final") data.title = "Synthesized Recommendation";
    results[stage.key] = data;
    ctx.emit({ type: "role", key: stage.key, data });
    context.push({ label: stage.label, text: content });
  }
  return { results };
}

const DEBATE_ROLE_INFO = {
  advocate: { label: "Advocate" },
  challenger: { label: "Challenger" },
  arbiter: { label: "Arbiter" },
};

export async function runDebate(ctx, { question, roles, turnLimit }) {
  const { maxOutputChars, maxStageInputChars } = ctx.cfg;
  const smart = turnLimit === "smart";
  const maxCycles = smart ? MAX_DEBATE_CYCLES : turnLimit;
  const half = Math.floor(maxStageInputChars / 2);
  ctx.emit({
    type: "start",
    mode: "debate",
    maxCycles,
    smart,
    roles: Object.fromEntries(Object.keys(DEBATE_ROLE_INFO).map((r) => [r, { id: roles[r], ...modelInfo(roles[r]) }])),
  });

  const cycles = [];
  let previous = null;
  let stopReason = null;
  let finalOutput = null;

  const step = async (cycle, role, system, input) => {
    ctx.emit({ type: "role_start", cycle, role });
    const r = await ctx.call(roles[role], system, input);
    if (!r.ok) {
      ctx.emit({ type: "role_error", cycle, role, message: `${DEBATE_ROLE_INFO[role].label} (${modelName(roles[role])}) ${r.message}` });
      return null;
    }
    ctx.emit({ type: "role_complete", cycle, role });
    return clip(stripFence(r.text), maxOutputChars);
  };

  for (let cycle = 1; cycle <= maxCycles; cycle++) {
    ctx.emit({ type: "cycle_start", cycle });
    const failEarly = (role) => {
      const who = `${DEBATE_ROLE_INFO[role].label} (${modelName(roles[role])})`;
      if (cycle === 1) throw new RunFailure(`The ${who} did not answer, so the debate could not finish. Please try again.`);
      stopReason = `Stopped after round ${cycle - 1}: the ${who} did not answer in round ${cycle}.`;
    };

    const advocate = await step(
      cycle,
      "advocate",
      P.debate.advocate(Boolean(previous)),
      P.debate.advocateInput(question, previous && { challenger: clip(previous.challenger, half), arbiter: clip(previous.arbiter, half) }),
    );
    if (advocate === null) {
      failEarly("advocate");
      break;
    }
    const challenger = await step(cycle, "challenger", P.debate.challenger(), P.debate.challengerInput(question, clip(advocate, maxStageInputChars)));
    if (challenger === null) {
      failEarly("challenger");
      break;
    }
    const arbiterRaw = await step(
      cycle,
      "arbiter",
      P.debate.arbiter(smart, cycle, maxCycles),
      P.debate.arbiterInput(question, clip(advocate, half), clip(challenger, half)),
    );
    if (arbiterRaw === null) {
      failEarly("arbiter");
      break;
    }
    const verdict = parseConvergence(arbiterRaw);
    let converged = false;
    if (smart) {
      if (verdict.converged === true) {
        converged = true;
        stopReason = verdict.reason ? `The Arbiter judged the debate settled: ${verdict.reason}` : "The Arbiter judged the debate settled.";
      } else if (cycle >= maxCycles) {
        converged = true;
        stopReason = `Reached the maximum of ${maxCycles} rounds.`;
      }
    } else if (cycle >= maxCycles) {
      stopReason = `Completed the requested ${maxCycles} round${maxCycles === 1 ? "" : "s"}.`;
    }
    const data = {
      advocate_output: advocate,
      challenger_output: challenger,
      arbiter_output: verdict.text || arbiterRaw,
      converged,
    };
    cycles.push(data);
    finalOutput = data.arbiter_output;
    ctx.emit({ type: "cycle_complete", cycle, data });
    previous = { challenger, arbiter: data.arbiter_output };
    if (converged) break;
  }

  const n = cycles.length;
  return {
    final_output: finalOutput,
    summary: `Completed ${n} debate round${n === 1 ? "" : "s"}.`,
    stop_reason: stopReason,
    cycles,
  };
}

export const MODES = { council: runCouncil, dxo: runDxo, debate: runDebate };

/** Upper bound on planned calls (without retries), used for the up-front reservation. */
export function plannedModels(mode, input) {
  if (mode === "council") return [...input.members, input.chairman];
  if (mode === "dxo") return ["lead", "reviewer", "expert", "analyst", "final"].map((r) => input.roles[r]);
  const cycles = input.turnLimit === "smart" ? MAX_DEBATE_CYCLES : input.turnLimit;
  const out = [];
  for (let i = 0; i < cycles; i++) out.push(input.roles.advocate, input.roles.challenger, input.roles.arbiter);
  return out;
}
