import test from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { artifactsDir, eventsFile, loadConfig, logFile, memoryFile } from "../src/config.ts";
import { safeKey } from "../src/state.ts";
import { tempDir } from "./helpers.ts";

test("loadConfig falls back to safe defaults with an empty environment", () => {
  const root = tempDir();
  const config = loadConfig({ OWLSHIFT_REPO_ROOT: root });
  assert.equal(config.repoRoot, root);
  assert.equal(config.owner, "nuomi8-ai");
  assert.equal(config.repo, "owlshift");
  assert.equal(config.baseBranch, "main");
  assert.equal(config.runsDir, join(root, "runs"));
  assert.equal(config.worktreeRoot, join(root, ".owlshift", "worktrees"));
  assert.equal(config.sonarHostUrl, "https://sonarcloud.io");
  assert.equal(config.sonarOrganization, "nuomi8-ai");
  assert.equal(config.sonarProjectKey, "nuomi8-ai_owlshift");
  assert.equal(config.sonarToken, "");
  assert.equal(config.githubToken, "");
  assert.equal(config.githubMode, "live");
  assert.equal(config.model, "google:gemini-3.5-flash-lite");
  assert.equal(config.tirionCommand, "tirion");
  assert.equal(config.tirionAccess, "workspace");
  assert.equal(config.tirionTimeoutMs, 45 * 60 * 1000);
  assert.deepEqual(config.tirionExtraArgs, []);
  assert.equal(config.testCommand, "npm test --silent");
  assert.equal(config.testTimeoutMs, 10 * 60 * 1000);
  assert.equal(config.gateTimeoutMs, 15 * 60 * 1000);
  assert.equal(config.gatePollMs, 10 * 1000);
  assert.equal(config.durationMs, 6.5 * 60 * 60 * 1000);
  assert.equal(config.roundIntervalMs, 20 * 60 * 1000);
  assert.equal(config.maxIssuesPerRound, 2);
  assert.equal(config.maxIssuesPerNight, 6);
  assert.equal(config.maxAttemptsPerIssue, 2);
  assert.equal(config.autoMerge, "low-risk");
  assert.equal(config.scout, true);
  assert.equal(config.once, false);
  assert.equal(config.dryRun, false);
  assert.equal(config.echo, false);
});

test("loadConfig reads, trims and validates environment overrides", () => {
  const root = tempDir();
  const config = loadConfig({
    OWLSHIFT_REPO_ROOT: root,
    OWLSHIFT_REPO: "acme/widgets",
    OWLSHIFT_BASE_BRANCH: "  develop  ",
    OWLSHIFT_RUNS_DIR: "evidence/runs",
    OWLSHIFT_WORKTREE_ROOT: "/tmp/owlshift-worktrees",
    SONAR_HOST_URL: "https://sonar.example.com/",
    SONAR_TOKEN: " sonar-secret ",
    GITHUB_TOKEN: "gh-secret",
    OWLSHIFT_GITHUB_MODE: "fake",
    OWLSHIFT_MODEL: "echo",
    TIRION_CMD: "/opt/tirion",
    OWLSHIFT_TIRION_ACCESS: "full",
    OWLSHIFT_TIRION_TIMEOUT_MS: "120000",
    OWLSHIFT_TIRION_EXTRA_ARGS: "--no-subagents  --max-model-requests 4",
    OWLSHIFT_TEST_COMMAND: "npm run test:fast",
    OWLSHIFT_TEST_TIMEOUT_MS: "nope",
    OWLSHIFT_GATE_TIMEOUT_MS: "30000",
    OWLSHIFT_GATE_POLL_MS: "250",
    OWLSHIFT_DURATION_HOURS: "7",
    OWLSHIFT_ROUND_MINUTES: "15",
    OWLSHIFT_MAX_ISSUES_PER_ROUND: "3",
    OWLSHIFT_MAX_ISSUES_PER_NIGHT: "9",
    OWLSHIFT_MAX_ATTEMPTS: "4",
    OWLSHIFT_AUTO_MERGE: "never",
    OWLSHIFT_SCOUT: "no",
    OWLSHIFT_ONCE: "yes",
    OWLSHIFT_DRY_RUN: "TRUE",
    OWLSHIFT_ECHO: "on",
  });
  assert.equal(config.owner, "acme");
  assert.equal(config.repo, "widgets");
  assert.equal(config.baseBranch, "develop");
  assert.equal(config.runsDir, join(root, "evidence", "runs"));
  assert.equal(config.worktreeRoot, "/tmp/owlshift-worktrees");
  assert.equal(config.sonarHostUrl, "https://sonar.example.com");
  assert.equal(config.sonarOrganization, "acme");
  assert.equal(config.sonarProjectKey, "acme_widgets");
  assert.equal(config.sonarToken, "sonar-secret");
  assert.equal(config.githubToken, "gh-secret");
  assert.equal(config.githubMode, "fake");
  assert.equal(config.model, "echo");
  assert.equal(config.tirionCommand, "/opt/tirion");
  assert.equal(config.tirionAccess, "full");
  assert.equal(config.tirionTimeoutMs, 120000);
  assert.deepEqual(config.tirionExtraArgs, ["--no-subagents", "--max-model-requests", "4"]);
  assert.equal(config.testCommand, "npm run test:fast");
  assert.equal(config.testTimeoutMs, 10 * 60 * 1000, "an unparsable number keeps the default");
  assert.equal(config.gateTimeoutMs, 30000);
  assert.equal(config.gatePollMs, 250);
  assert.equal(config.durationMs, 7 * 60 * 60 * 1000);
  assert.equal(config.roundIntervalMs, 15 * 60 * 1000);
  assert.equal(config.maxIssuesPerRound, 3);
  assert.equal(config.maxIssuesPerNight, 9);
  assert.equal(config.maxAttemptsPerIssue, 4);
  assert.equal(config.autoMerge, "never");
  assert.equal(config.scout, false);
  assert.equal(config.once, true);
  assert.equal(config.dryRun, true);
  assert.equal(config.echo, true);
});

test("loadConfig rejects a repository without an owner/name pair", () => {
  assert.throws(() => loadConfig({ OWLSHIFT_REPO: "too-short" }), /OWLSHIFT_REPO must look like owner\/repo/);
  assert.throws(() => loadConfig({ OWLSHIFT_REPO: "/widgets" }), /OWLSHIFT_REPO must look like owner\/repo/);
});

test("loadConfig applies explicit overrides on top of the environment", () => {
  const root = tempDir();
  const base = loadConfig(
    { OWLSHIFT_REPO_ROOT: root, OWLSHIFT_AUTO_MERGE: "always", OWLSHIFT_GITHUB_MODE: "fake", OWLSHIFT_ECHO: "false" },
    { autoMerge: "low-risk", dryRun: true, maxIssuesPerNight: 1 },
  );
  assert.equal(base.autoMerge, "low-risk");
  assert.equal(base.dryRun, true);
  assert.equal(base.maxIssuesPerNight, 1);
  assert.equal(base.githubMode, "fake");
  assert.equal(base.echo, false);

  const loose = loadConfig({ OWLSHIFT_REPO_ROOT: root, OWLSHIFT_AUTO_MERGE: "sometimes", OWLSHIFT_GITHUB_MODE: "other", OWLSHIFT_DURATION_HOURS: "abc" });
  assert.equal(loose.autoMerge, "low-risk");
  assert.equal(loose.githubMode, "live");
  assert.equal(loose.durationMs, 6.5 * 60 * 60 * 1000);
  assert.equal(loose.echo, false);
});

test("derived paths stay under runs/ and sanitise issue keys", () => {
  const root = tempDir();
  const config = loadConfig({ OWLSHIFT_REPO_ROOT: root });
  assert.equal(logFile(config), join(root, "runs", "night-shift.log"));
  assert.equal(eventsFile(config), join(root, "runs", "events.jsonl"));
  assert.equal(memoryFile(config), join(root, "runs", "state", "memory.json"));
  assert.equal(artifactsDir(config, "AYq9Rk1loose-eq"), join(root, "runs", "artifacts", "AYq9Rk1loose-eq"));
  assert.equal(artifactsDir(config, "repo:key/with spaces"), join(root, "runs", "artifacts", "repo_key_with_spaces"));
  assert.equal(safeKey("x".repeat(200)).length, 120);
  assert.equal(safeKey("AYq9Rk1loose-eq"), "AYq9Rk1loose-eq");
});
