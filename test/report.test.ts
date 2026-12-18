import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { morningReportPath, renderMorningReport, writeMorningReport, type ReportInput } from "../src/report.ts";
import type { IssueState } from "../src/state.ts";
import { tempDir } from "./helpers.ts";

function issue(key: string, patch: Partial<IssueState>): IssueState {
  const now = "2026-12-19T02:14:00.000Z";
  return { issueKey: key, status: "queued", attempts: 0, createdAt: now, updatedAt: now, ...patch };
}

const BASE: ReportInput = {
  date: "2026-12-19",
  projectKey: "nuomi8-ai_owlshift",
  sonarUrl: "https://sonarcloud.io",
  outcomes: [],
};

test("morning report keeps a quiet night short and honest", () => {
  const markdown = renderMorningReport(BASE);
  assert.match(markdown, /# 🌙 Owlshift Morning Report — 2026-12-19/);
  assert.match(markdown, /A quiet night: SonarQube had no open issues left/);
  assert.match(markdown, /_No issues were queued tonight\._/);
  assert.match(markdown, /Main branch: not checked this shift/);
  assert.match(markdown, /_Nothing needs you this morning\._/);
  assert.doesNotMatch(markdown, /## Honest notes/);
  assert.match(markdown, /Shift: \? → \?/);
  assert.match(markdown, /Rounds: 0 · Heartbeats: 0 · Crashes recovered: 0/);
});

test("morning report renders every outcome, the gate and what needs the human", () => {
  const outcomes: IssueState[] = [
    issue("AYmerged", {
      status: "merged",
      rule: "javascript:S1440",
      prNumber: 12,
      prUrl: "https://github.com/nuomi8-ai/owlshift/pull/12",
      outcome: { status: "merged", summary: "Smell fixed and gate is green.", gateStatus: "OK" },
    }),
    issue("AYneeds", {
      status: "needs_review",
      rule: "typescript:S1534",
      prNumber: 13,
      prUrl: "https://github.com/nuomi8-ai/owlshift/pull/13",
      outcome: { status: "needs_review", summary: "BUG waits for your review.", gateStatus: "OK" },
    }),
    issue("AYfailed", {
      status: "failed",
      rule: "javascript:S100",
      outcome: { status: "failed", summary: "Tirion hit its timeout." },
    }),
    issue("AYskipped", { status: "skipped", rule: "javascript:S1128" }),
  ];
  const markdown = renderMorningReport({
    ...BASE,
    narrative: "Scribe wrote this from the night's facts.",
    outcomes,
    mainGate: { status: "OK", passed: true, conditions: [{ metricKey: "new_coverage", status: "OK" }] },
    night: { startedAt: "2026-12-19T02:14:00Z", endedAt: "2026-12-19T08:44:00Z", rounds: 19, heartbeats: 19, crashesRecovered: 1 },
    logHighlights: ["[02:15] [fix] handing issue to Tirion | issue=AYmerged", "[03:13] [resume] checkpoint found"],
  });

  assert.match(markdown, /^Scribe wrote this from the night's facts\.$/m);
  // Table rows: icon + label + linked pull request (or an em dash when there is none).
  assert.match(markdown, /\| \[AYmerged\]\(https:\/\/sonarcloud\.io\/project\/issues\?id=nuomi8-ai_owlshift&issues=AYmerged&open=AYmerged\) \| javascript:S1440 \| ✅ merged \| \[#12\]\(https:\/\/github\.com\/nuomi8-ai\/owlshift\/pull\/12\) \|/);
  assert.match(markdown, /\| \[AYneeds\]\(.*\) \| typescript:S1534 \| 🟡 needs you \| \[#13\]/);
  assert.match(markdown, /\| \[AYfailed\]\(.*\) \| javascript:S100 \| ❌ failed \| — \|/);
  assert.match(markdown, /\| \[AYskipped\]\(.*\) \| javascript:S1128 \| ⏭️ skipped \| — \|/);

  assert.match(markdown, /- Main branch: \*\*OK\*\* — OK \(1 conditions\)/);
  assert.match(markdown, /- AYmerged on \[#12\]\(https:\/\/github\.com\/nuomi8-ai\/owlshift\/pull\/12\): \*\*OK\*\* — Smell fixed and gate is green\./);
  assert.match(markdown, /- AYneeds on \[#13\]\(https:\/\/github\.com\/nuomi8-ai\/owlshift\/pull\/13\): \*\*OK\*\* — BUG waits for your review\./);

  // Only the needs_review item is queued for the human.
  assert.match(markdown, /- \[ \] AYneeds — \[PR #13\]\(https:\/\/github\.com\/nuomi8-ai\/owlshift\/pull\/13\): BUG waits for your review\./);
  assert.doesNotMatch(markdown, /- \[ \] AYmerged/);

  assert.match(markdown, /## Honest notes/);
  assert.match(markdown, /- AYfailed: \*\*failed\*\* — Tirion hit its timeout\./);
  assert.match(markdown, /- AYskipped: \*\*skipped\*\* — no details recorded/);

  assert.match(markdown, /- Shift: 2026-12-19T02:14:00Z → 2026-12-19T08:44:00Z/);
  assert.match(markdown, /- Rounds: 19 · Heartbeats: 19 · Crashes recovered: 1/);
  assert.match(markdown, /### Log highlights/);
  assert.match(markdown, /\[03:13\] \[resume\] checkpoint found/);
});

test("default narrative adapts to what happened in the night", () => {
  const one = renderMorningReport({ ...BASE, outcomes: [issue("AY1", { status: "needs_review", outcome: { status: "needs_review", summary: "one" } })] });
  assert.match(one, /The crew worked on 1 SonarQube issue while you slept\. 0 went through Tirion, passed the tests and the SonarQube quality gate and were merged\. 1 needs your eyes in the morning\./);
  assert.match(one, /- \[ \] AY1: one/);

  const many = renderMorningReport({
    ...BASE,
    outcomes: [
      issue("AY1", { status: "merged", outcome: { status: "merged", summary: "ok" } }),
      issue("AY2", { status: "failed", outcome: { status: "failed", summary: "boom" } }),
      issue("AY3", { status: "failed" }),
    ],
  });
  assert.match(many, /The crew worked on 3 SonarQube issues while you slept\. 1 went through Tirion, passed the tests and the SonarQube quality gate and was merged\. 2 could not be completed — the notes below say why\./);
  assert.match(many, /- AY2: \*\*failed\*\* — boom/);
  assert.match(many, /- AY3: \*\*failed\*\* — no details recorded/);
});

test("morning report path and writer place the markdown in the runs directory", () => {
  const runsDir = join(tempDir(), "runs");
  assert.equal(morningReportPath(runsDir, "2026-12-19"), join(runsDir, "morning-report-2026-12-19.md"));
  const file = writeMorningReport(runsDir, "2026-12-19", "# report\n");
  assert.equal(file, join(runsDir, "morning-report-2026-12-19.md"));
  assert.equal(existsSync(file), true);
  assert.equal(readFileSync(file, "utf8"), "# report\n");
});
