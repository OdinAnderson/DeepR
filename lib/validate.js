import { DEFAULTS, isAllowedModel } from "./models.js";

export const MIN_COUNCIL_MEMBERS = 2;
export const MAX_COUNCIL_MEMBERS = 4;
export const MAX_DEBATE_CYCLES = 3;
export const DXO_ROLES = Object.freeze(["lead", "reviewer", "expert", "analyst", "final"]);
export const DEBATE_ROLES = Object.freeze(["advocate", "challenger", "arbiter"]);

const isPlainObject = (v) => v !== null && typeof v === "object" && !Array.isArray(v);
const fail = (code) => ({ ok: false, code });

function onlyKeys(obj, allowed) {
  return Object.keys(obj).every((k) => allowed.includes(k));
}

function checkQuestion(q, cfg) {
  if (typeof q !== "string") return fail("bad_request");
  const question = q.trim();
  if (!question) return fail("empty");
  if (question.length > cfg.maxPromptChars) return fail("too_long");
  return { ok: true, question };
}

/** A role map: every key known, every value an allowlisted id; missing keys get defaults. */
function checkRoles(roles, names, defaults) {
  if (roles === undefined) return { ok: true, roles: Object.fromEntries(names.map((n) => [n, defaults[n]])) };
  if (!isPlainObject(roles) || !onlyKeys(roles, names)) return fail("bad_request");
  const out = {};
  for (const name of names) {
    const id = roles[name] === undefined ? defaults[name] : roles[name];
    if (!isAllowedModel(id)) return fail("bad_model");
    out[name] = id;
  }
  return { ok: true, roles: out };
}

/**
 * Validate a run request. Everything is checked here, before anything is counted or
 * spent: unknown fields, model ids outside the allowlist, sizes and counts.
 *
 *   council: { question, members?: [id, ...] (2-4, unique), chairman?: id }
 *   dxo:     { question, roles?: { lead, reviewer, expert, analyst, final } }
 *   debate:  { question, roles?: { advocate, challenger, arbiter }, turnLimit?: "smart"|1|2|3 }
 */
export function validateRun(mode, payload, cfg) {
  if (!isPlainObject(payload)) return fail("bad_request");

  if (mode === "council") {
    if (!onlyKeys(payload, ["question", "members", "chairman"])) return fail("bad_request");
    const members = payload.members === undefined ? [...DEFAULTS.council.members] : payload.members;
    const chairman = payload.chairman === undefined ? DEFAULTS.council.chairman : payload.chairman;
    if (!Array.isArray(members)) return fail("bad_request");
    if (members.length > MAX_COUNCIL_MEMBERS * 4) return fail("bad_request");
    if (!members.every(isAllowedModel) || !isAllowedModel(chairman)) return fail("bad_model");
    if (new Set(members).size !== members.length) return fail("bad_members");
    if (members.length < MIN_COUNCIL_MEMBERS || members.length > MAX_COUNCIL_MEMBERS) return fail("bad_members");
    const q = checkQuestion(payload.question, cfg);
    if (!q.ok) return q;
    return { ok: true, input: { question: q.question, members, chairman } };
  }

  if (mode === "dxo") {
    if (!onlyKeys(payload, ["question", "roles"])) return fail("bad_request");
    const r = checkRoles(payload.roles, DXO_ROLES, DEFAULTS.dxo);
    if (!r.ok) return r;
    const q = checkQuestion(payload.question, cfg);
    if (!q.ok) return q;
    return { ok: true, input: { question: q.question, roles: r.roles } };
  }

  if (mode === "debate") {
    if (!onlyKeys(payload, ["question", "roles", "turnLimit"])) return fail("bad_request");
    const r = checkRoles(payload.roles, DEBATE_ROLES, DEFAULTS.debate);
    if (!r.ok) return r;
    let turnLimit = payload.turnLimit === undefined ? DEFAULTS.debate.turnLimit : payload.turnLimit;
    if (typeof turnLimit === "string" && /^[1-9]$/.test(turnLimit)) turnLimit = Number(turnLimit);
    if (!(turnLimit === "smart" || (Number.isInteger(turnLimit) && turnLimit >= 1 && turnLimit <= MAX_DEBATE_CYCLES))) {
      return fail("bad_turns");
    }
    const q = checkQuestion(payload.question, cfg);
    if (!q.ok) return q;
    return { ok: true, input: { question: q.question, roles: r.roles, turnLimit } };
  }

  return fail("bad_request");
}
