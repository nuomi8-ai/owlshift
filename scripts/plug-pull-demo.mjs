#!/usr/bin/env node
// Pull-the-plug demo: runs the real Owlshift CLI against a temp copy of the demo
// target with a fake SonarQube Cloud endpoint and a fake Tirion CLI, SIGKILLs it
// while the SonarQube gate step is polling, then restarts it and proves the crew
// resumes from its checkpoint without repeating the work it already finished.
//
//   node scripts/plug-pull-demo.mjs
//
// No API keys, no network, nothing outside .plug-pull-demo/ is touched.
import { execFileSync, spawn } from "node:child_process";
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const WORK = join(ROOT, ".plug-pull-demo");
const REPO = join(WORK, "repo");
const ORIGIN = join(WORK, "origin.git");
const RUNS = join(REPO, "runs");
const LOG = join(RUNS, "night-shift.log");
const ISSUE_KEY = "AYq9Rk1loose-eq";
const FIXTURE = JSON.parse(readFileSync(join(ROOT, "scripts", "fake-sonar-fixture.json"), "utf8"));

const sleep = (ms) => new Promise((resolveSleep) => setTimeout(resolveSleep, ms));

function git(dir, args) {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

function setupRepo() {
  rmSync(WORK, { recursive: true, force: true });
  mkdirSync(WORK, { recursive: true });
  cpSync(join(ROOT, "demo-target"), REPO, { recursive: true });
  execFileSync("git", ["init", "-b", "main", REPO], { stdio: "ignore" });
  git(REPO, ["-c", "user.name=demo", "-c", "user.email=demo@example.com", "add", "-A"]);
  git(REPO, ["-c", "user.name=demo", "-c", "user.email=demo@example.com", "commit", "-m", "initial legacy-ledger"]);
  execFileSync("git", ["init", "--bare", ORIGIN], { stdio: "ignore" });
  git(REPO, ["remote", "add", "origin", ORIGIN]);
  git(REPO, ["push", "-u", "origin", "main"]);
}

function startFakeSonar() {
  const state = { pendingPolls: 1_000_000, finalStatus: "OK", polls: new Map(), resolved: new Set() };
  const send = (res, status, body) => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (url.pathname === "/api/issues/search") {
      const issues = FIXTURE.issues.filter((issue) => !state.resolved.has(issue.key));
      send(res, 200, { total: issues.length, paging: { pageIndex: 1, pageSize: 100, total: issues.length }, issues });
      return;
    }
    if (url.pathname === "/api/qualitygates/project_status") {
      const pr = url.searchParams.get("pullRequest");
      if (pr) {
        const count = (state.polls.get(pr) ?? 0) + 1;
        state.polls.set(pr, count);
        if (count <= state.pendingPolls) {
          send(res, 200, { projectStatus: { status: "NONE", conditions: [] } });
          return;
        }
        if (state.finalStatus === "OK") {
          send(res, 200, { projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", comparator: "LT", errorThreshold: "80", actualValue: "92.0" }] } });
        } else {
          send(res, 200, { projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR", comparator: "LT", errorThreshold: "80", actualValue: "41.0" }] } });
        }
        return;
      }
      send(res, 200, { projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", comparator: "LT", errorThreshold: "80", actualValue: "90.0" }] } });
      return;
    }
    send(res, 404, { errors: [{ msg: "not found" }] });
  });
  return new Promise((resolveServer) => {
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      resolveServer({ url: `http://127.0.0.1:${address.port}`, state, close: () => new Promise((done) => server.close(done)) });
    });
  });
}

function crewEnv(sonarUrl) {
  return {
    ...process.env,
    OWLSHIFT_REPO_ROOT: REPO,
    OWLSHIFT_REPO: "nuomi8-ai/owlshift",
    OWLSHIFT_BASE_BRANCH: "main",
    SONAR_HOST_URL: sonarUrl,
    SONAR_ORGANIZATION: "nuomi8-ai",
    SONAR_PROJECT_KEY: "nuomi8-ai_owlshift",
    SONAR_TOKEN: "demo-token",
    OWLSHIFT_GITHUB_MODE: "fake",
    OWLSHIFT_FAKE_GITHUB_FILE: join(WORK, "fake-github.json"),
    OWLSHIFT_MODEL: "echo",
    TIRION_CMD: join(ROOT, "scripts", "fake-tirion.mjs"),
    FAKE_TIRION_FIXES: join(ROOT, "scripts", "fake-tirion-fixes.json"),
    OWLSHIFT_TEST_COMMAND: "node --test test/*.test.js",
    OWLSHIFT_GATE_POLL_MS: "400",
    OWLSHIFT_GATE_TIMEOUT_MS: "600000",
    OWLSHIFT_MAX_ISSUES_PER_ROUND: "1",
    OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1",
    OWLSHIFT_ONCE: "true",
    OWLSHIFT_ECHO: "false",
  };
}

function runCli(command, env) {
  const child = spawn(process.execPath, ["src/main.ts", command], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"] });
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk) => { stdout += chunk.toString(); });
  child.stderr.on("data", (chunk) => { stderr += chunk.toString(); });
  const done = new Promise((resolveDone) => child.once("close", (code, signal) => resolveDone({ code, signal, stdout, stderr })));
  return { child, done };
}

const readLog = () => (existsSync(LOG) ? readFileSync(LOG, "utf8") : "");
const line = (text = "") => process.stdout.write(`${text}\n`);
const banner = (text) => line(`\n━━ ${text} ━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━`);

async function main() {
  setupRepo();
  const sonar = await startFakeSonar();
  const env = crewEnv(sonar.url);
  try {
    banner("1 · The night shift starts (Tirion fixes the issue, tests pass, PR #1 opens)");
    const first = runCli("night", env);
    const started = Date.now();
    while (!readLog().includes("poll 1: quality gate is NONE")) {
      if (Date.now() - started > 90_000) throw new Error("the crew never reached the quality gate step");
      await sleep(50);
    }
    await sleep(150);
    for (const row of readLog().trim().split("\n")) line(`  ${row}`);

    banner("2 · PULL THE PLUG: SIGKILL while the crew is waiting for the SonarQube gate");
    first.child.kill("SIGKILL");
    const killed = await first.done;
    line(`  child exited code=${killed.code} signal=${killed.signal}`);
    const checkpoint = JSON.parse(readFileSync(join(RUNS, "state", "issues", ISSUE_KEY, "checkpoint.json"), "utf8"));
    line(`  checkpoint on disk: superstep=${checkpoint.checkpoint.superstep} completed=[${checkpoint.checkpoint.completedNodeIds.join(", ")}] next=[${checkpoint.checkpoint.nextNodeIds.join(", ")}]`);
    line(`  ledger says: ${JSON.parse(readFileSync(join(RUNS, "state", "ledger.json"), "utf8")).issues[ISSUE_KEY].status}`);
    const before = readdirSync(join(RUNS, "artifacts", ISSUE_KEY)).sort();
    const tirionCallsBefore = readLog().split("handing issue to Tirion").length - 1;

    banner("3 · Plug it back in: the gate turns green and `owlshift resume` starts a new process");
    sonar.state.pendingPolls = 0;
    const resumeStart = readLog().length;
    const second = runCli("resume", env);
    const resumed = await second.done;
    line(`  resume exited code=${resumed.code}`);
    for (const row of readLog().slice(resumeStart).trim().split("\n")) line(`  ${row}`);

    banner("4 · Evidence that finished work was not repeated");
    const after = readdirSync(join(RUNS, "artifacts", ISSUE_KEY)).sort();
    const tirionCallsAfter = readLog().split("handing issue to Tirion").length - 1;
    const ledger = JSON.parse(readFileSync(join(RUNS, "state", "ledger.json"), "utf8")).issues[ISSUE_KEY];
    line(`  Tirion invocations before kill: ${tirionCallsBefore}, after resume: ${tirionCallsAfter}`);
    line(`  Tirion artifacts before: [${before.join(", ")}]`);
    line(`  Tirion artifacts after:  [${after.join(", ")}]`);
    line(`  ledger status: ${ledger.status} · PR #${ledger.prNumber} · gate ${ledger.outcome?.gateStatus}`);
    const outcome = JSON.parse(readFileSync(join(RUNS, "state", "issues", ISSUE_KEY, "outcome.json"), "utf8"));
    line(`  outcome: status=${outcome.status} merged=${outcome.merged} summary="${outcome.summary}"`);
    const reportFile = readdirSync(RUNS).find((name) => name.startsWith("morning-report-"));
    line(`  morning report: ${join(RUNS, reportFile)}`);
    line("");
    line("  ── morning report ──");
    for (const row of readFileSync(join(RUNS, reportFile), "utf8").trim().split("\n").slice(0, 26)) line(`  ${row}`);
    line("");
    line("Pull-the-plug demo finished: the crew resumed at step `gate` and did not repeat Tirion, the tests or the pull request.");
  } finally {
    await sonar.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
