import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Ledger, loadCheckpoint } from "../src/state.ts";
import { crewEnv, makeTempRepo, PROJECT_ROOT, readLog, startFakeSonar } from "./helpers.ts";

async function waitFor(predicate: () => boolean, timeoutMs = 30_000, label = "condition"): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`timed out waiting for ${label}`);
    await new Promise((resolve) => setTimeout(resolve, 40));
  }
}

function runCli(command: string, env: NodeJS.ProcessEnv): { child: ReturnType<typeof spawn>; done: Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }> } {
  const child = spawn(process.execPath, ["src/main.ts", command], { cwd: PROJECT_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout?.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
  child.stderr?.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
  const done = new Promise<{ code: number | null; signal: NodeJS.Signals | null; stdout: string; stderr: string }>((resolve) => {
    child.once("close", (code, signal) => resolve({ code, signal, stdout, stderr }));
  });
  return { child, done };
}

test("pull-the-plug: SIGKILL mid-gate, restart resumes from the checkpoint and does not repeat finished work", { timeout: 120_000 }, async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 1_000_000, pullRequestGate: "OK", mainGate: "OK" });
  const issueKey = "AYq9Rk1loose-eq";
  try {
    const env = crewEnv(repo.dir, sonar.url, {
      OWLSHIFT_MAX_ISSUES_PER_ROUND: "1",
      OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1",
      OWLSHIFT_ONCE: "true",
      OWLSHIFT_GATE_POLL_MS: "150",
      OWLSHIFT_GATE_TIMEOUT_MS: "60000",
      OWLSHIFT_FAKE_GITHUB_FILE: join(repo.root, "fake-github.json"),
    });
    const runsDir = join(repo.dir, "runs");

    // ── 1. Start the shift; wait until the crew is polling the SonarQube gate ──
    const first = runCli("night", env);
    await waitFor(() => readLog(runsDir).includes("poll 1: quality gate is NONE"), 90_000, "the gate polling to start");
    assert.match(readLog(runsDir), /\[pr\] opened pull request #1/);

    // ── 2. Pull the plug: SIGKILL while the gate step is in flight ─────────────
    first.child.kill("SIGKILL");
    const killed = await first.done;
    assert.equal(killed.signal, "SIGKILL");

    const ledgerAfterKill = new Ledger(runsDir);
    assert.equal(ledgerAfterKill.get(issueKey)?.status, "in_progress");
    assert.equal(ledgerAfterKill.get(issueKey)?.attempts, 1);
    const checkpoint = loadCheckpoint(runsDir, issueKey);
    assert.ok(checkpoint, "checkpoint file exists after the kill");
    assert.equal(checkpoint.checkpoint.phase, "after_superstep");
    assert.deepEqual(checkpoint.checkpoint.nextNodeIds, ["gate"]);
    assert.deepEqual(checkpoint.checkpoint.completedNodeIds, ["issue", "prepare", "brief", "fix", "verify", "open_pr"]);

    const fixesBefore = readdirSync(join(runsDir, "artifacts", issueKey)).sort();
    assert.deepEqual(fixesBefore, ["fix.diffstat.txt", "fix.patch", "prompt.md", "tirion-answer.md", "tirion-result.json"]);
    const fixResultBefore = readFileSync(join(runsDir, "artifacts", issueKey, "tirion-result.json"), "utf8");
    assert.equal(readLog(runsDir).split("handing issue to Tirion").length - 1, 1, "Tirion was called once before the kill");
    const pollsBefore = sonar.gatePolls.get("1") ?? 0;
    assert.ok(pollsBefore >= 1);

    // ── 3. Plug it back in: the gate turns green and the crew restarts ──────────
    sonar.setPullRequestGate({ pendingPolls: 0 });
    const second = runCli("resume", env);
    const resumed = await second.done;
    assert.equal(resumed.code, 0, `resume failed: ${resumed.stderr}\n${resumed.stdout}`);

    // ── 4. Same work arrives at done, without repeating finished steps ──────────
    const log = readLog(runsDir);
    assert.match(log, new RegExp(`\\[recover\\] found an unfinished work order after a crash: ${issueKey}`));
    assert.match(log, /\[resume\] checkpoint found: continuing from step gate \| issue=AYq9Rk1loose-eq superstep=5 completed=issue,prepare,brief,fix,verify,open_pr next=gate/);
    assert.equal(log.split("handing issue to Tirion").length - 1, 1, "Tirion was NOT called again after resume");
    assert.equal(log.split("running tests").length - 1, 1, "tests were NOT rerun after resume");
    assert.equal(log.split("opened pull request").length - 1, 1, "no second pull request was opened");

    const ledgerAfterResume = new Ledger(runsDir);
    assert.equal(ledgerAfterResume.get(issueKey)?.status, "merged");
    assert.equal(ledgerAfterResume.get(issueKey)?.attempts, 1, "a resume does not count as a new attempt");
    assert.equal(ledgerAfterResume.get(issueKey)?.prNumber, 1);

    const outcome = JSON.parse(readFileSync(join(runsDir, "state", "issues", issueKey, "outcome.json"), "utf8")) as { status: string; merged: boolean };
    assert.equal(outcome.status, "merged");
    assert.equal(outcome.merged, true);
    assert.deepEqual(readdirSync(join(runsDir, "artifacts", issueKey)).sort(), fixesBefore, "no new Tirion run artifacts appeared");
    assert.equal(readFileSync(join(runsDir, "artifacts", issueKey, "tirion-result.json"), "utf8"), fixResultBefore);
    assert.ok((sonar.gatePolls.get("1") ?? 0) > pollsBefore, "the gate was polled again after resume");
    assert.equal(existsSync(join(runsDir, "morning-report-2026-12-19.md")) || existsSync(join(runsDir, `morning-report-${new Date().toISOString().slice(0, 10)}.md`)), true);

    // The resume consumed the checkpoint: a third start does not redo the issue.
    const third = runCli("resume", env);
    const thirdDone = await third.done;
    assert.equal(thirdDone.code, 0);
    assert.equal(readLog(runsDir).split("handing issue to Tirion").length - 1, 1);
  } finally {
    await sonar.close();
  }
});
