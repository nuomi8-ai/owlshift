import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-core";
import { createAgentSpecs } from "../src/agents.ts";
import { eventsFile, logFile, memoryFile } from "../src/config.ts";
import { FakeGitHubClient } from "../src/github.ts";
import { createLogger } from "../src/logger.ts";
import { SonarClient } from "../src/sonar.ts";
import { Ledger, issueDir, readJsonFile } from "../src/state.ts";
import { writeWorkorder, type CrewContext, type FixResult, type GateResult, type OutcomeRecord, type PrResult, type VerifyResult } from "../src/tools.ts";
import { runIssueWorkflow, type IssueShiftInput } from "../src/workflow.ts";
import { crewConfig, makeTempRepo, readLog, startFakeSonar } from "./helpers.ts";

const ISSUE_KEY = "AYq9Rk1loose-eq";

function shiftInput(issueKey = ISSUE_KEY): IssueShiftInput {
  return {
    issueKey,
    rule: "javascript:S1440",
    type: "CODE_SMELL",
    severity: "MAJOR",
    component: "src/ledger.js",
    location: "src/ledger.js:4",
    line: 4,
    message: "Use '===' instead of '=='.",
  };
}

async function crew(repoDir: string, sonarUrl: string, overrides: Record<string, string | undefined> = {}) {
  const config = crewConfig(repoDir, sonarUrl, overrides);
  const logger = createLogger({ logFile: logFile(config), eventsFile: eventsFile(config) });
  const github = new FakeGitHubClient();
  const memory = new FileMemoryStore(memoryFile(config));
  const sonar = new SonarClient({ hostUrl: sonarUrl, token: "test-token", organization: "nuomi8-ai" });
  const ctx: CrewContext = { config, logger, sonar, github, memory };
  return { config, logger, github, memory, ctx };
}

test("one issue's shift: prepare → Scout brief → Tirion → tests → PR → gate → Keeper → merged", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 2, pullRequestGate: "OK" });
  try {
    const { config, github, ctx } = await crew(repo.dir, sonar.url, { OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1" });
    writeWorkorder(config, {
      issueKey: ISSUE_KEY,
      rule: "javascript:S1440",
      type: "CODE_SMELL",
      severity: "MAJOR",
      component: "src/ledger.js",
      line: 4,
      message: "Use '===' instead of '=='.",
      branch: `owlshift/${ISSUE_KEY}`,
      createdAt: new Date().toISOString(),
    });

    const result = await runIssueWorkflow({ ctx, agents: createAgentSpecs("echo"), input: shiftInput() });
    assert.equal(result.status, "succeeded");
    assert.equal(result.resumed, false);
    assert.deepEqual(result.steps.map((step) => `${step.nodeId}:${step.status}`), [
      "issue:succeeded",
      "prepare:succeeded",
      "brief:succeeded",
      "fix:succeeded",
      "verify:succeeded",
      "open_pr:succeeded",
      "gate:succeeded",
      "keeper:succeeded",
      "land:succeeded",
      "done:succeeded",
    ]);

    const dir = issueDir(config.runsDir, ISSUE_KEY);
    assert.equal(existsSync(join(dir, "checkpoint.json")), true);
    const fix = readJsonFile<FixResult>(join(dir, "fix-result.json"));
    assert.equal(fix?.ok, true);
    assert.equal(fix?.filesChanged, 1);
    assert.equal(fix?.vortex?.analysis?.change_status, "clean");
    const verify = readJsonFile<VerifyResult>(join(dir, "verify-result.json"));
    assert.equal(verify?.passed, true);
    const pr = readJsonFile<PrResult>(join(dir, "pr-result.json"));
    assert.equal(pr?.ok, true);
    assert.equal(pr?.number, 1);
    const gate = readJsonFile<GateResult>(join(dir, "gate-result.json"));
    assert.equal(gate?.passed, true);
    assert.equal(gate?.polls, 3);
    const outcome = readJsonFile<OutcomeRecord>(join(dir, "outcome.json"));
    assert.equal(outcome?.status, "merged");
    assert.equal(outcome?.merged, true);
    assert.equal(outcome?.gateStatus, "OK");

    const ledger = new Ledger(config.runsDir);
    assert.equal(ledger.get(ISSUE_KEY)?.status, "merged");
    assert.equal(ledger.get(ISSUE_KEY)?.prNumber, 1);
    assert.equal(ledger.get(ISSUE_KEY)?.attempts, 0);
    assert.equal(github.pullRequests[0]?.merged, true);

    // The fix really landed in the issue worktree.
    const worktreeLedger = readFileSync(join(repo.dir, ".owlshift", "worktrees", ISSUE_KEY, "src/ledger.js"), "utf8");
    assert.match(worktreeLedger, /if \(item\.qty === 0\) \{/);

    const log = readLog(config.runsDir);
    assert.match(log, /\[prepare\] created worktree/);
    assert.match(log, /\[fix\] handing issue to Tirion/);
    assert.match(log, /\[fix\] Tirion finished \| issue=AYq9Rk1loose-eq outcome=completed files=1/);
    assert.match(log, /\[verify\] tests passed/);
    assert.match(log, /\[pr\] opened pull request #1/);
    assert.match(log, /\[gate\] poll 1: quality gate is NONE/);
    assert.match(log, /\[gate\] sonarqube quality gate: PASSED/);
    assert.match(log, /\[land\] outcome recorded: merged \(merged\)/);
  } finally {
    await sonar.close();
  }
});

test("a red quality gate leaves the pull request open for a human instead of merging", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0, pullRequestGate: "ERROR" });
  try {
    const { config, github, ctx } = await crew(repo.dir, sonar.url, { OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1" });
    writeWorkorder(config, {
      issueKey: ISSUE_KEY,
      rule: "javascript:S1440",
      type: "CODE_SMELL",
      severity: "MAJOR",
      component: "src/ledger.js",
      line: 4,
      message: "Use '===' instead of '=='.",
      branch: `owlshift/${ISSUE_KEY}`,
      createdAt: new Date().toISOString(),
    });
    const result = await runIssueWorkflow({ ctx, agents: createAgentSpecs("echo"), input: shiftInput() });
    assert.equal(result.status, "succeeded");

    const dir = issueDir(config.runsDir, ISSUE_KEY);
    const gate = readJsonFile<GateResult>(join(dir, "gate-result.json"));
    assert.equal(gate?.passed, false);
    assert.equal(gate?.status, "ERROR");
    const outcome = readJsonFile<OutcomeRecord>(join(dir, "outcome.json"));
    assert.equal(outcome?.status, "needs_review");
    assert.equal(outcome?.merged, false);
    assert.match(outcome?.reason ?? "", /quality gate is ERROR/);

    const ledger = new Ledger(config.runsDir);
    assert.equal(ledger.get(ISSUE_KEY)?.status, "needs_review");
    assert.equal(github.pullRequests[0]?.merged, undefined);
    assert.match(readLog(config.runsDir), /sonarqube quality gate: FAILED/);
  } finally {
    await sonar.close();
  }
});

test("a dry run stops before push, PR and merge and records skipped", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0 });
  try {
    const { config, ctx } = await crew(repo.dir, sonar.url, { OWLSHIFT_DRY_RUN: "true", OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1" });
    writeWorkorder(config, {
      issueKey: ISSUE_KEY,
      rule: "javascript:S1440",
      type: "CODE_SMELL",
      severity: "MAJOR",
      component: "src/ledger.js",
      line: 4,
      message: "Use '===' instead of '=='.",
      branch: `owlshift/${ISSUE_KEY}`,
      createdAt: new Date().toISOString(),
    });
    const result = await runIssueWorkflow({ ctx, agents: createAgentSpecs("echo"), input: shiftInput() });
    assert.equal(result.status, "succeeded");
    const dir = issueDir(config.runsDir, ISSUE_KEY);
    const pr = readJsonFile<PrResult>(join(dir, "pr-result.json"));
    assert.equal(pr?.ok, false);
    assert.equal(pr?.skipped, true);
    const outcome = readJsonFile<OutcomeRecord>(join(dir, "outcome.json"));
    assert.equal(outcome?.status, "skipped");
    assert.match(outcome?.reason ?? "", /dry run/);
    // Nothing was pushed to origin.
    assert.equal(existsSync(join(repo.origin, "refs", "heads", "owlshift")), false);
  } finally {
    await sonar.close();
  }
});
