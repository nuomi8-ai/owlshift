import test from "node:test";
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildTirionEnv, buildTirionPrompt, runTirion } from "../src/tirion.ts";
import { DEMO_TARGET, FAKE_TIRION, FAKE_TIRION_FIXES, tempDir } from "./helpers.ts";

test("buildTirionPrompt contains the issue, the brief and the guardrails", () => {
  const prompt = buildTirionPrompt({
    issueKey: "AYx1",
    rule: "javascript:S1440",
    type: "CODE_SMELL",
    severity: "MAJOR",
    component: "src/ledger.js",
    line: 4,
    message: "Use '===' instead of '=='.",
    brief: "Change the comparison only.",
    testCommand: "npm test",
    projectKey: "nuomi8-ai_owlshift",
    issueUrl: "https://sonarcloud.io/project/issues?id=p&issues=AYx1",
  });
  assert.match(prompt, /Key: AYx1/);
  assert.match(prompt, /Location: src\/ledger\.js, line 4/);
  assert.match(prompt, /Change the comparison only\./);
  assert.match(prompt, /Do NOT run git commit/);
  assert.match(prompt, /npm test/);
});

test("buildTirionEnv keeps model keys and TIRION_* but hides GitHub/Sonar secrets", () => {
  const env = buildTirionEnv({
    PATH: "/bin",
    HOME: "/home/x",
    GEMINI_API_KEY: "g",
    TIRION_HOME: "/tmp/tirion",
    TIRION_VORTEX_TOKEN: "v",
    GITHUB_TOKEN: "ghp_secret",
    SONAR_TOKEN: "sq_secret",
    LC_ALL: "C.UTF-8",
  });
  assert.equal(env.PATH, "/bin");
  assert.equal(env.GEMINI_API_KEY, "g");
  assert.equal(env.TIRION_HOME, "/tmp/tirion");
  assert.equal(env.TIRION_VORTEX_TOKEN, "v");
  assert.equal(env.GITHUB_TOKEN, undefined);
  assert.equal(env.SONAR_TOKEN, undefined);
  assert.equal(env.LC_ALL, "C.UTF-8");
});

test("runTirion runs the stub, parses the result JSON and captures the answer", async () => {
  const dir = tempDir();
  const repo = join(dir, "repo");
  const artifacts = join(dir, "artifacts");
  cpSync(DEMO_TARGET, repo, { recursive: true });

  const result = await runTirion({
    command: FAKE_TIRION,
    cwd: repo,
    prompt: "- Location: src/ledger.js, line 4\n- Message: Use '===' instead of '=='. Use '===' instead of '=='.\n",
    artifactsDir: artifacts,
    timeoutMs: 20_000,
    env: { ...process.env, FAKE_TIRION_FIXES: FAKE_TIRION_FIXES },
  });
  assert.equal(result.ok, true);
  assert.equal(result.outcome.status, "completed");
  assert.match(result.finalText, /Fixed javascript:S1440/);
  assert.equal(result.vortex?.phase, "ready");
  assert.equal(result.vortex?.analysis?.change_status, "clean");
  assert.ok(existsSync(join(artifacts, "tirion-result.json")));
  assert.ok(existsSync(join(artifacts, "prompt.md")));
  const ledger = readFileSync(join(repo, "src/ledger.js"), "utf8");
  assert.match(ledger, /if \(item\.qty === 0\) \{/);
});

test("runTirion reports a failed run when the CLI exits non-zero", async () => {
  const dir = tempDir();
  const repo = join(dir, "repo");
  cpSync(DEMO_TARGET, repo, { recursive: true });
  const result = await runTirion({
    command: FAKE_TIRION,
    cwd: repo,
    prompt: "noop",
    artifactsDir: join(dir, "artifacts"),
    timeoutMs: 20_000,
    env: { ...process.env, FAKE_TIRION_MODE: "fail" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.exitCode, 1);
  assert.match(result.error ?? "", /exited 1/);
});

test("runTirion kills a hung run after the timeout", async () => {
  const dir = tempDir();
  const repo = join(dir, "repo");
  cpSync(DEMO_TARGET, repo, { recursive: true });
  const started = Date.now();
  const result = await runTirion({
    command: FAKE_TIRION,
    cwd: repo,
    prompt: "noop",
    artifactsDir: join(dir, "artifacts"),
    timeoutMs: 400,
    env: { ...process.env, FAKE_TIRION_MODE: "sleep", FAKE_TIRION_SLEEP_MS: "5000" },
  });
  assert.equal(result.ok, false);
  assert.equal(result.timedOut, true);
  assert.match(result.error ?? "", /timed out/);
  assert.ok(Date.now() - started < 5000);
});

test("runTirion reports a missing executable as a failed run", async () => {
  const dir = tempDir();
  mkdirSync(join(dir, "artifacts"), { recursive: true });
  writeFileSync(join(dir, "artifacts", ".keep"), "");
  const result = await runTirion({
    command: "/nonexistent/tirion-binary",
    cwd: dir,
    prompt: "x",
    artifactsDir: join(dir, "artifacts"),
    timeoutMs: 1000,
  });
  assert.equal(result.ok, false);
  assert.match(result.error ?? "", /spawn error|ENOENT/i);
});
