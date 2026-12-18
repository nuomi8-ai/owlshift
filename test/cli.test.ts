import test from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFlags } from "../src/main.ts";
import { crewEnv, makeTempRepo, PROJECT_ROOT, startFakeSonar } from "./helpers.ts";

interface CliResult {
  readonly code: number | null;
  readonly stdout: string;
  readonly stderr: string;
}

function runCli(args: readonly string[], env: NodeJS.ProcessEnv): Promise<CliResult> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["src/main.ts", ...args], { cwd: PROJECT_ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString("utf8"); });
    child.once("close", (code) => resolve({ code, stdout, stderr }));
  });
}

test("parseFlags maps CLI flags onto configuration overrides", () => {
  const flags = parseFlags(["--hours", "2", "--round-minutes", "5", "--max-issues", "3", "--per-round", "1", "--model", "echo", "--auto-merge", "never", "--dry-run", "--once", "--echo"]);
  assert.equal(flags.durationMs, 2 * 3_600_000);
  assert.equal(flags.roundIntervalMs, 5 * 60_000);
  assert.equal(flags.maxIssuesPerNight, 3);
  assert.equal(flags.maxIssuesPerRound, 1);
  assert.equal(flags.model, "echo");
  assert.equal(flags.autoMerge, "never");
  assert.equal(flags.dryRun, true);
  assert.equal(flags.once, true);
  assert.equal(flags.echo, true);
  assert.equal(parseFlags(["--auto-merge", "always"]).autoMerge, "always");
  assert.equal(parseFlags(["--auto-merge", "other"]).autoMerge, "low-risk");
  assert.equal(parseFlags(["--repo", "a/b"]).repo, undefined);
  assert.throws(() => parseFlags(["--hours"]), /Missing value/);
  assert.throws(() => parseFlags(["--bogus"]), /Unknown flag/);
});

test("help prints usage and rejects unknown commands", async () => {
  const repo = makeTempRepo();
  const env = crewEnv(repo.dir, "http://127.0.0.1:9");
  const help = await runCli(["help"], env);
  assert.equal(help.code, 0);
  assert.match(help.stdout, /Usage:/);
  assert.match(help.stdout, /node src\/main\.ts night/);
  const unknown = await runCli(["frobnicate"], env);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /Unknown command "frobnicate"/);
});

test("doctor reports the environment checks and returns non-zero when something is missing", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ mainGate: "OK" });
  try {
    const env = crewEnv(repo.dir, sonar.url, {
      OWLSHIFT_GITHUB_MODE: "fake",
      OWLSHIFT_MODEL: "echo",
      TIRION_CMD: "/nonexistent/tirion-binary",
    });
    const result = await runCli(["doctor"], env);
    assert.match(result.stdout, /✓ node/);
    assert.match(result.stdout, /✓ git/);
    assert.match(result.stdout, /✓ repository/);
    assert.match(result.stdout, /✓ sonar gate\s+OK/);
    assert.match(result.stdout, /✓ github\s+fake client/);
    assert.match(result.stdout, /⚠ tirion/);
    assert.match(result.stdout, /Owlshift doctor: \d+\/\d+ checks ok/);
    assert.equal(result.code, 1, "doctor exits non-zero when tirion is missing");
  } finally {
    await sonar.close();
  }
});

test("report writes a morning report from the ledger as it stands", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0, mainGate: "OK" });
  try {
    const env = crewEnv(repo.dir, sonar.url, {
      OWLSHIFT_ONCE: "true",
      OWLSHIFT_MAX_ISSUES_PER_ROUND: "1",
      OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1",
      OWLSHIFT_GATE_POLL_MS: "10",
    });
    const night = await runCli(["night", "--once"], env);
    assert.equal(night.code, 0, night.stderr);
    assert.match(night.stdout, /1 merged/);

    const report = await runCli(["report"], env);
    assert.equal(report.code, 0, report.stderr);
    assert.match(report.stdout, /Morning report written to/);
    const date = new Date().toISOString().slice(0, 10);
    const file = join(repo.dir, "runs", `morning-report-${date}.md`);
    assert.equal(existsSync(file), true);
    const markdown = readFileSync(file, "utf8");
    assert.match(markdown, /Owlshift Morning Report/);
    assert.match(markdown, /merged/);
    assert.match(markdown, /Night stats/);
  } finally {
    await sonar.close();
  }
});

test("night exits non-zero and explains itself when an argument is invalid", async () => {
  const repo = makeTempRepo();
  const env = crewEnv(repo.dir, "http://127.0.0.1:9");
  const bad = await runCli(["night", "--nope"], env);
  assert.equal(bad.code, 1);
  assert.match(bad.stderr, /Unknown flag --nope/);
});
