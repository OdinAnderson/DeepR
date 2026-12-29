// Turning model replies into display fields, tolerating fenced or imperfect JSON.

/** Cut text to at most `max` characters, marking the cut. */
export function clip(text, max) {
  const s = String(text ?? "");
  if (s.length <= max) return s;
  return `${s.slice(0, Math.max(0, max - 16)).trimEnd()}\n\n[…truncated]`;
}

function tryParse(text) {
  try {
    const v = JSON.parse(text);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : null;
  } catch {
    return null;
  }
}

/**
 * Find a JSON object in a reply: the whole text, a ```json fenced block, or the span
 * from the first "{" to the last "}"; each also retried without trailing commas.
 * Returns the object or null.
 */
export function parseJsonObject(text) {
  const s = String(text ?? "").trim();
  const candidates = [s];
  const fence = /```(?:json|JSON)?\s*([\s\S]*?)```/.exec(s);
  if (fence) candidates.push(fence[1].trim());
  const first = s.indexOf("{");
  const last = s.lastIndexOf("}");
  if (first !== -1 && last > first) candidates.push(s.slice(first, last + 1));
  for (const c of candidates) {
    const v = tryParse(c) ?? tryParse(c.replace(/,\s*([}\]])/g, "$1"));
    if (v) return v;
  }
  return null;
}

/** Strip a wrapping code fence from a plain-markdown reply. */
export function stripFence(text) {
  const s = String(text ?? "").trim();
  const m = /^```[a-zA-Z]*\s*\n([\s\S]*?)\n?```$/.exec(s);
  return m ? m[1].trim() : s;
}

function asText(value) {
  if (typeof value === "string") return value.trim();
  if (Array.isArray(value)) {
    return value
      .map((v) => (typeof v === "string" ? v.trim() : asText(v)))
      .filter(Boolean)
      .map((v) => `- ${v}`)
      .join("\n");
  }
  if (value && typeof value === "object") {
    return Object.entries(value)
      .map(([k, v]) => `**${k}:** ${asText(v)}`)
      .join("\n\n");
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return "";
}

function asPercent(value) {
  const n = typeof value === "string" ? Number(value.replace(/%$/, "")) : value;
  if (typeof n !== "number" || !Number.isFinite(n)) return null;
  return Math.round(Math.min(100, Math.max(0, n)));
}

function asList(value, maxItems = 6, maxChars = 300) {
  if (!Array.isArray(value)) return [];
  return value
    .map((v) => clip(asText(v), maxChars))
    .filter(Boolean)
    .slice(0, maxItems);
}

/** First paragraph of a markdown text, without heading marks, at most `max` chars. */
function firstParagraph(text, max = 300) {
  const paragraphs = String(text)
    .split(/\n\s*\n/)
    .map((p) => p.replace(/^#+\s*/gm, "").trim())
    .filter(Boolean);
  return clip(paragraphs[0] ?? "", max);
}

/** A council member reply: { summary, reasoning, confidence|null }, never empty. */
export function parseMemberReply(text, maxChars) {
  const obj = parseJsonObject(text);
  if (obj) {
    const summary = asText(obj.summary);
    const reasoning = asText(obj.reasoning);
    if (summary || reasoning) {
      return {
        summary: clip(summary || firstParagraph(reasoning), 1200),
        reasoning: clip(reasoning || summary, maxChars),
        confidence: asPercent(obj.confidence),
      };
    }
  }
  const plain = stripFence(text);
  return { summary: firstParagraph(plain), reasoning: clip(plain, maxChars), confidence: null };
}

/** The chairman's reply: { finalDecision, consensusScore|null, agreements, disagreements }. */
export function parseChairmanReply(text, maxChars) {
  const obj = parseJsonObject(text);
  if (obj) {
    const finalDecision = asText(obj.finalDecision ?? obj.final_decision ?? obj.decision);
    if (finalDecision) {
      return {
        finalDecision: clip(finalDecision, maxChars),
        consensusScore: asPercent(obj.consensusScore ?? obj.consensus_score),
        agreements: asList(obj.agreements),
        disagreements: asList(obj.disagreements),
      };
    }
  }
  return { finalDecision: clip(stripFence(text), maxChars), consensusScore: null, agreements: [], disagreements: [] };
}

const CONVERGENCE_RE = /\[CONVERGENCE:\s*(YES|NO)\b([^\]]*)\]/i;

/** Arbiter convergence marker: { converged: true|false|null, reason, text (marker removed) }. */
export function parseConvergence(text) {
  const m = CONVERGENCE_RE.exec(text);
  const cleaned = String(text).replace(/\[CONVERGENCE:[^\]]*\]/gi, "").trim();
  if (!m) return { converged: null, reason: null, text: cleaned };
  const reason = m[2].replace(/^\s*[-–—:]\s*/, "").trim() || null;
  return { converged: m[1].toUpperCase() === "YES", reason, text: cleaned };
}
