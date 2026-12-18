/** The morning report: the handover the night crew leaves for the human. */
import { writeTextAtomic } from "./state.ts";
import type { IssueState, IssueStatus } from "./state.ts";
import { describeGate } from "./sonar.ts";
import type { SonarGateResult } from "./sonar.ts";
import { join } from "node:path";

export interface ReportNightStats {
  readonly startedAt?: string;
  readonly endedAt?: string;
  readonly rounds?: number;
  readonly heartbeats?: number;
  readonly crashesRecovered?: number;
}

export interface ReportInput {
  readonly date: string;
  readonly projectKey: string;
  readonly sonarUrl: string;
  readonly outcomes: readonly IssueState[];
  readonly mainGate?: SonarGateResult | null;
  readonly night?: ReportNightStats;
  /** Optional narrative from Scribe (the LLM agent); a template is used when absent. */
  readonly narrative?: string;
  readonly logHighlights?: readonly string[];
}

const STATUS_ICON: Record<IssueStatus, string> = {
  queued: "⏳",
  in_progress: "⏳",
  pr_open: "🟡",
  gate_pending: "🟡",
  merged: "✅",
  needs_review: "🟡",
  failed: "❌",
  skipped: "⏭️",
};

const STATUS_LABEL: Record<IssueStatus, string> = {
  queued: "queued",
  in_progress: "interrupted",
  pr_open: "PR open",
  gate_pending: "waiting for gate",
  merged: "merged",
  needs_review: "needs you",
  failed: "failed",
  skipped: "skipped",
};

function sonarIssueUrl(sonarUrl: string, projectKey: string, issueKey: string): string {
  return `${sonarUrl}/project/issues?id=${encodeURIComponent(projectKey)}&issues=${encodeURIComponent(issueKey)}&open=${encodeURIComponent(issueKey)}`;
}

function defaultNarrative(outcomes: readonly IssueState[]): string {
  const merged = outcomes.filter((state) => state.status === "merged").length;
  const needs = outcomes.filter((state) => state.status === "needs_review").length;
  const failed = outcomes.filter((state) => state.status === "failed").length;
  if (outcomes.length === 0) {
    return "A quiet night: SonarQube had no open issues left for the crew, so the agents only checked the quality gate and went back to sleep.";
  }
  const parts = [`The crew worked on ${outcomes.length} SonarQube issue${outcomes.length === 1 ? "" : "s"} while you slept.`];
  parts.push(`${merged} went through Tirion, passed the tests and the SonarQube quality gate and ${merged === 1 ? "was" : "were"} merged.`);
  if (needs > 0) parts.push(`${needs} need${needs === 1 ? "s" : ""} your eyes in the morning.`);
  if (failed > 0) parts.push(`${failed} could not be completed — the notes below say why.`);
  return parts.join(" ");
}

export function renderMorningReport(input: ReportInput): string {
  const lines: string[] = [];
  lines.push(`# 🌙 Owlshift Morning Report — ${input.date}`);
  lines.push("");
  lines.push("## The night in a sentence");
  lines.push((input.narrative ?? defaultNarrative(input.outcomes)).trim());
  lines.push("");
  lines.push("## What happened while you were asleep");
  if (input.outcomes.length === 0) {
    lines.push("");
    lines.push("_No issues were queued tonight._");
  } else {
    lines.push("");
    lines.push("| Issue | Rule | Outcome | Pull request |");
    lines.push("| --- | --- | --- | --- |");
    for (const state of input.outcomes) {
      const icon = STATUS_ICON[state.status] ?? "•";
      const link = `[${state.issueKey}](${sonarIssueUrl(input.sonarUrl, input.projectKey, state.issueKey)})`;
      const rule = state.rule ?? "";
      const outcome = `${icon} ${STATUS_LABEL[state.status] ?? state.status}`;
      const pr = state.prUrl ? `[#${state.prNumber ?? "?"}](${state.prUrl})` : "—";
      lines.push(`| ${link} | ${rule} | ${outcome} | ${pr} |`);
    }
  }
  lines.push("");
  lines.push("## SonarQube quality gate");
  lines.push("");
  if (input.mainGate) {
    lines.push(`- Main branch: **${input.mainGate.status}** — ${describeGate(input.mainGate)}`);
  } else {
    lines.push("- Main branch: not checked this shift");
  }
  const withGate = input.outcomes.filter((state) => state.outcome?.gateStatus);
  for (const state of withGate) {
    const pr = state.prUrl ? `[#${state.prNumber ?? "?"}](${state.prUrl})` : "pull request";
    lines.push(`- ${state.issueKey} on ${pr}: **${state.outcome?.gateStatus}** — ${state.outcome?.summary ?? ""}`);
  }
  lines.push("");
  lines.push("## Needs you");
  lines.push("");
  const queue = input.outcomes.filter((state) => state.status === "needs_review" || state.status === "pr_open" || state.status === "gate_pending");
  if (queue.length === 0) {
    lines.push("_Nothing needs you this morning._");
  } else {
    for (const state of queue) {
      const pr = state.prUrl ? ` — [PR #${state.prNumber ?? "?"}](${state.prUrl})` : "";
      lines.push(`- [ ] ${state.issueKey}${pr}: ${state.outcome?.summary ?? "pull request is open"}`);
    }
  }
  lines.push("");
  const notes: string[] = [];
  for (const state of input.outcomes) {
    if (state.status === "failed" || state.status === "skipped") {
      notes.push(`- ${state.issueKey}: **${state.status}** — ${state.outcome?.summary ?? state.outcome?.reason ?? "no details recorded"}`);
    }
  }
  if (notes.length > 0) {
    lines.push("## Honest notes");
    lines.push("");
    lines.push(...notes);
    lines.push("");
  }
  lines.push("## Night stats");
  lines.push("");
  const night = input.night ?? {};
  lines.push(`- Shift: ${night.startedAt ?? "?"} → ${night.endedAt ?? "?"}`);
  lines.push(`- Rounds: ${night.rounds ?? 0} · Heartbeats: ${night.heartbeats ?? 0} · Crashes recovered: ${night.crashesRecovered ?? 0}`);
  if (input.logHighlights && input.logHighlights.length > 0) {
    lines.push("");
    lines.push("### Log highlights");
    lines.push("");
    lines.push("```text");
    lines.push(...input.logHighlights);
    lines.push("```");
  }
  lines.push("");
  lines.push("_Written by Scribe, the Owlshift night crew. Run log: `runs/night-shift.log`._");
  lines.push("");
  return lines.join("\n");
}

export function morningReportPath(runsDir: string, date: string): string {
  return join(runsDir, `morning-report-${date}.md`);
}

export function writeMorningReport(runsDir: string, date: string, markdown: string): string {
  const file = morningReportPath(runsDir, date);
  writeTextAtomic(file, markdown);
  return file;
}
