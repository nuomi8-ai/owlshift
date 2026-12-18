/** The three Omega agents of the night crew: Scout, Keeper and Scribe. */
import { agent, type AgentSpec } from "@future-agi/omega-core";

export interface AgentSpecs {
  readonly scout: AgentSpec;
  readonly keeper: AgentSpec;
  readonly scribe: AgentSpec;
}

export const SCOUT_INSTRUCTIONS = [
  "You are Scout, the triage planner of the Owlshift night crew.",
  "You receive open SonarQube issues from a repository and a short memory of past attempts.",
  "Pick the issues that are safe and worthwhile to fix unattended tonight.",
  "Prefer small, self-contained maintainability issues (CODE_SMELL) in files that have tests.",
  "Treat security issues (VULNERABILITY) and BLOCKER issues as high risk: pick them only when nothing safer exists, and mark them high.",
  "Reply with JSON only, no prose: an array of at most {limit} objects:",
  '[{"issueKey":"...","risk":"low|medium|high","score":0-100,"reason":"one sentence","brief":"precise instructions for the coding agent fixing this issue"}]',
].join("\n");

export const KEEPER_INSTRUCTIONS = [
  "You are Keeper, the gatekeeper of the Owlshift night crew.",
  "You receive the evidence for one SonarQube issue: what Tirion changed, the test result, and the SonarQube quality gate result for the pull request.",
  "Decide whether the change can be merged without a human (low-risk maintainability fix, tests pass, quality gate OK) or needs a human in the morning.",
  "Reply with JSON only, no prose:",
  '{"verdict":"approve|needs_human|reject","summary":"one sentence for the morning report","reason":"why","morningBullets":["short bullet", "..."]}',
].join("\n");

export const SCRIBE_INSTRUCTIONS = [
  "You are Scribe, the morning reporter of the Owlshift night crew.",
  "You receive a JSON summary of the night: every issue the crew touched, what happened, the quality gate status, and what needs the human.",
  "Write a short, warm, honest paragraph (3-5 sentences) for the morning report's section 'The night in a sentence'.",
  "Admit what went wrong or was skipped. Never invent work that the JSON does not show.",
  "Do not write a heading and do not repeat the issue table: both are printed separately. Reply with the paragraph only.",
].join("\n");

export function createAgentSpecs(model: string): AgentSpecs {
  const scout = agent({ id: "owlshift-scout", name: "Owlshift Scout", instructions: SCOUT_INSTRUCTIONS, model, tools: [] }).spec;
  const keeper = agent({ id: "owlshift-keeper", name: "Owlshift Keeper", instructions: KEEPER_INSTRUCTIONS, model, tools: [] }).spec;
  const scribe = agent({ id: "owlshift-scribe", name: "Owlshift Scribe", instructions: SCRIBE_INSTRUCTIONS, model, tools: [] }).spec;
  return { scout, keeper, scribe };
}

// ── JSON extraction that tolerates chatter and code fences ────────────────────

export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, "").trim();
  try {
    return JSON.parse(cleaned);
  } catch {
    // fall through to bracket scanning
  }
  for (const [open, close] of [["{", "}"], ["[", "]"]] as const) {
    const start = cleaned.indexOf(open);
    const end = cleaned.lastIndexOf(close);
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(cleaned.slice(start, end + 1));
      } catch {
        // try the next bracket type
      }
    }
  }
  return null;
}

// ── Scout ─────────────────────────────────────────────────────────────────────

export interface ScoutCandidate {
  readonly issueKey: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly component: string;
  readonly line?: number;
  readonly message: string;
}

export interface ScoutPick {
  readonly issueKey: string;
  readonly score: number;
  readonly risk: "low" | "medium" | "high";
  readonly reason: string;
  readonly brief: string;
}

const SEVERITY_SCORE: Record<string, number> = { BLOCKER: 5, CRITICAL: 4, MAJOR: 3, MINOR: 2, INFO: 1 };
const TYPE_SCORE: Record<string, number> = { CODE_SMELL: 3, BUG: 2, VULNERABILITY: 1 };

export function riskOf(candidate: Pick<ScoutCandidate, "type" | "severity">): "low" | "medium" | "high" {
  if (candidate.type === "VULNERABILITY") return "high";
  if (candidate.type === "BUG" || candidate.severity === "BLOCKER" || candidate.severity === "CRITICAL") return "medium";
  return "low";
}

export function defaultBrief(candidate: ScoutCandidate): string {
  const where = candidate.line ? `${candidate.component} line ${candidate.line}` : candidate.component;
  return [
    `SonarQube rule ${candidate.rule} flagged ${where}: "${candidate.message}".`,
    "Fix exactly this finding in place, keeping the public behaviour unchanged, then add or adjust a test if behaviour changed and run the test suite.",
  ].join(" ");
}

/** Deterministic triage used when the model is unreachable or its reply is not usable JSON. */
export function deterministicScoutPlan(candidates: readonly ScoutCandidate[], options: { alreadyTried: readonly string[]; limit: number }): ScoutPick[] {
  const tried = new Set(options.alreadyTried);
  return candidates
    .filter((candidate) => !tried.has(candidate.issueKey))
    .map((candidate) => {
      const score = (TYPE_SCORE[candidate.type] ?? 0) * 10 + (SEVERITY_SCORE[candidate.severity] ?? 0) * 2 + (candidate.line ? 1 : 0);
      const risk = riskOf(candidate);
      return {
        issueKey: candidate.issueKey,
        score,
        risk,
        reason: `${candidate.type} ${candidate.severity} · rule ${candidate.rule}`,
        brief: defaultBrief(candidate),
      } satisfies ScoutPick;
    })
    .sort((a, b) => b.score - a.score || a.issueKey.localeCompare(b.issueKey))
    .slice(0, options.limit);
}

export function scoutPrompt(candidates: readonly ScoutCandidate[], memoryHints: readonly string[], limit: number): string {
  const compact = candidates.map((candidate) => ({
    issueKey: candidate.issueKey,
    rule: candidate.rule,
    type: candidate.type,
    severity: candidate.severity,
    file: candidate.line ? `${candidate.component}:${candidate.line}` : candidate.component,
    message: candidate.message.slice(0, 240),
  }));
  return [
    `Limit: ${limit} issue(s).`,
    memoryHints.length > 0 ? `What we remember from earlier nights:\n${memoryHints.map((hint) => `- ${hint}`).join("\n")}` : "No memories from earlier nights.",
    `Open SonarQube issues:\n${JSON.stringify(compact, null, 1)}`,
    "Return the JSON array of picks now.",
  ].join("\n\n");
}

export function parseScoutPlan(text: string, candidates: readonly ScoutCandidate[], limit: number): ScoutPick[] | null {
  const parsed = extractJson(text);
  const list = Array.isArray(parsed) ? parsed : (parsed && typeof parsed === "object" && Array.isArray((parsed as { picks?: unknown }).picks) ? (parsed as { picks: unknown[] }).picks : null);
  if (!list) return null;
  const byKey = new Map(candidates.map((candidate) => [candidate.issueKey, candidate]));
  const picks: ScoutPick[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const raw = item as Record<string, unknown>;
    const issueKey = typeof raw.issueKey === "string" ? raw.issueKey : typeof raw.key === "string" ? raw.key : "";
    const candidate = byKey.get(issueKey);
    if (!candidate || picks.some((pick) => pick.issueKey === issueKey)) continue;
    const riskRaw = typeof raw.risk === "string" ? raw.risk.toLowerCase() : "";
    const risk = riskRaw === "low" || riskRaw === "medium" || riskRaw === "high" ? riskRaw : riskOf(candidate);
    const score = typeof raw.score === "number" && Number.isFinite(raw.score) ? raw.score : 50;
    const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : `${candidate.type} ${candidate.severity}`;
    const brief = typeof raw.brief === "string" && raw.brief.trim().length > 20 ? raw.brief.trim() : defaultBrief(candidate);
    picks.push({ issueKey, score, risk, reason, brief });
  }
  if (picks.length === 0) return null;
  return picks.slice(0, limit);
}

// ── Keeper ────────────────────────────────────────────────────────────────────

export interface KeeperVerdict {
  readonly verdict: "approve" | "needs_human" | "reject";
  readonly summary: string;
  readonly reason: string;
  readonly morningBullets: readonly string[];
}

export interface KeeperEvidence {
  readonly issueKey: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly message: string;
  readonly fixOk: boolean;
  readonly fixSummary: string;
  readonly filesChanged: number;
  readonly testsPassed: boolean;
  readonly testSummary: string;
  readonly gateStatus: string;
  readonly gateSummary: string;
  readonly vortexSummary?: string;
  readonly prUrl?: string;
}

export function keeperPrompt(evidence: KeeperEvidence): string {
  return [
    `Issue ${evidence.issueKey} (${evidence.rule}, ${evidence.type}/${evidence.severity}): ${evidence.message}`,
    `Tirion fix: ${evidence.fixOk ? "ok" : "failed"} — ${evidence.fixSummary}`,
    `Files changed: ${evidence.filesChanged}`,
    `Tests: ${evidence.testsPassed ? "passed" : "failed"} — ${evidence.testSummary}`,
    `Quality gate on the pull request: ${evidence.gateStatus} — ${evidence.gateSummary}`,
    evidence.vortexSummary ? `Tirion Vortex analysis: ${evidence.vortexSummary}` : "Tirion Vortex analysis: not available",
    evidence.prUrl ? `Pull request: ${evidence.prUrl}` : "No pull request was opened.",
    "Return the JSON verdict now.",
  ].join("\n");
}

export function defaultVerdict(evidence: KeeperEvidence): KeeperVerdict {
  if (!evidence.fixOk) {
    return { verdict: "reject", summary: `Tirion could not complete a fix for ${evidence.issueKey}.`, reason: evidence.fixSummary, morningBullets: [`Tirion stopped on ${evidence.issueKey}: ${evidence.fixSummary}`] };
  }
  if (!evidence.testsPassed) {
    return { verdict: "needs_human", summary: `Tirion's change for ${evidence.issueKey} left the tests failing.`, reason: evidence.testSummary, morningBullets: [`Tests failed on ${evidence.issueKey} — needs a look`] };
  }
  if (evidence.gateStatus !== "OK") {
    return { verdict: "needs_human", summary: `Change for ${evidence.issueKey} awaits a green SonarQube gate.`, reason: evidence.gateSummary, morningBullets: [`${evidence.issueKey}: pull request is open, quality gate is ${evidence.gateStatus}`] };
  }
  return { verdict: "approve", summary: `Fixed ${evidence.issueKey}: ${evidence.fixSummary}`, reason: "Tirion's fix passed the tests and the SonarQube quality gate.", morningBullets: [`Fixed ${evidence.issueKey}: ${evidence.fixSummary}`] };
}

export function parseKeeperVerdict(text: string, fallback: KeeperVerdict): KeeperVerdict {
  const parsed = extractJson(text);
  if (!parsed || typeof parsed !== "object") return fallback;
  const raw = parsed as Record<string, unknown>;
  const verdictRaw = typeof raw.verdict === "string" ? raw.verdict.toLowerCase() : "";
  const verdict = verdictRaw === "approve" || verdictRaw === "needs_human" || verdictRaw === "reject" ? verdictRaw : fallback.verdict;
  const summary = typeof raw.summary === "string" && raw.summary.trim() ? raw.summary.trim() : fallback.summary;
  const reason = typeof raw.reason === "string" && raw.reason.trim() ? raw.reason.trim() : fallback.reason;
  const bullets = Array.isArray(raw.morningBullets)
    ? raw.morningBullets.filter((bullet): bullet is string => typeof bullet === "string" && bullet.trim().length > 0)
    : fallback.morningBullets;
  return { verdict, summary, reason, morningBullets: bullets.length > 0 ? bullets : fallback.morningBullets };
}

// ── Scribe ────────────────────────────────────────────────────────────────────

export function scribePrompt(summary: unknown): string {
  return `Night summary JSON:\n${JSON.stringify(summary, null, 1)}\n\nWrite the paragraph for 'The night in a sentence' now (no heading).`;
}

export function parseScribeReport(text: string): string | null {
  const trimmed = text.trim().replace(/^#{1,6}\s*The night in a sentence\s*\n+/i, "").trim();
  if (!trimmed || /^Echo:\s*/i.test(trimmed)) return null;
  if (trimmed.length < 40) return null;
  return trimmed;
}
