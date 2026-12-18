/** Shared fixtures for Owlshift tests: temp git repos, a fake SonarQube API, test config. */
import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig, type OwlshiftConfig } from "../src/config.ts";

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
export const FAKE_TIRION = join(PROJECT_ROOT, "scripts", "fake-tirion.mjs");
export const FAKE_TIRION_FIXES = join(PROJECT_ROOT, "scripts", "fake-tirion-fixes.json");
export const FAKE_SONAR_FIXTURE = join(PROJECT_ROOT, "scripts", "fake-sonar-fixture.json");
export const DEMO_TARGET = join(PROJECT_ROOT, "demo-target");

// In-process crew runs build Tirion's environment from process.env, so point the
// stub's fix table at the fixtures once for every test file.
process.env.FAKE_TIRION_FIXES ??= FAKE_TIRION_FIXES;

export function tempDir(prefix = "owlshift-test-"): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export function git(dir: string, args: readonly string[]): string {
  return execFileSync("git", ["-C", dir, ...args], { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
}

export interface TempRepo {
  readonly root: string;
  readonly origin: string;
  readonly dir: string;
}

/**
 * Copy demo-target into a fresh git repository with a bare `origin` remote and
 * a `main` branch, so worktrees, commits and pushes behave like the real repo.
 */
export function makeTempRepo(): TempRepo {
  const base = tempDir("owlshift-repo-");
  const dir = join(base, "work");
  const origin = join(base, "origin.git");
  cpSync(DEMO_TARGET, dir, { recursive: true });
  execFileSync("git", ["init", "-b", "main", dir], { stdio: "ignore" });
  git(dir, ["-c", "user.name=test", "-c", "user.email=test@example.com", "add", "-A"]);
  git(dir, ["-c", "user.name=test", "-c", "user.email=test@example.com", "commit", "-m", "initial demo target"]);
  execFileSync("git", ["init", "--bare", origin], { stdio: "ignore" });
  git(dir, ["remote", "add", "origin", origin]);
  git(dir, ["push", "-u", "origin", "main"]);
  return { root: base, origin, dir };
}

export interface FakeSonarOptions {
  readonly fixturePath?: string;
  /** How many gate polls for a pull request return NONE before the final status. */
  readonly pendingPolls?: number;
  /** Final quality gate status of a pull request (`OK` or `ERROR`). */
  readonly pullRequestGate?: "OK" | "ERROR";
  /** Quality gate status of the main branch. */
  readonly mainGate?: "OK" | "ERROR" | "NONE";
  /** Poll count after which a pull request gate turns OK (defaults to pendingPolls). */
  readonly resolveAfterPolls?: number;
}

export interface FakeSonar {
  readonly url: string;
  readonly requests: { path: string; search: string; auth: string | undefined }[];
  readonly gatePolls: Map<string, number>;
  readonly resolved: Set<string>;
  /** Change how pull-request gates answer mid-test (e.g. release a pending gate after a crash). */
  setPullRequestGate(update: { pendingPolls?: number; finalStatus?: "OK" | "ERROR" }): void;
  close(): Promise<void>;
}

export async function startFakeSonar(options: FakeSonarOptions = {}): Promise<FakeSonar> {
  const fixture = JSON.parse(readFileSync(options.fixturePath ?? FAKE_SONAR_FIXTURE, "utf8")) as { issues: { key: string }[] };
  const issues = fixture.issues as (Record<string, unknown> & { key: string })[];
  const gateState = { pendingPolls: options.pendingPolls ?? 1, finalStatus: options.pullRequestGate ?? "OK" };
  const mainStatus = options.mainGate ?? "OK";
  const requests: { path: string; search: string; auth: string | undefined }[] = [];
  const gatePolls = new Map<string, number>();
  const resolved = new Set<string>();

  const send = (res: ServerResponse, status: number, body: unknown): void => {
    res.writeHead(status, { "content-type": "application/json" });
    res.end(JSON.stringify(body));
  };

  const handler = (req: IncomingMessage, res: ServerResponse): void => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requests.push({ path: url.pathname, search: url.search, auth: req.headers.authorization });
    if (url.pathname === "/api/issues/search") {
      const list = issues.filter((issue) => !resolved.has(issue.key));
      send(res, 200, { total: list.length, paging: { pageIndex: 1, pageSize: 100, total: list.length }, issues: list });
      return;
    }
    if (url.pathname === "/api/qualitygates/project_status") {
      const pr = url.searchParams.get("pullRequest");
      if (pr) {
        const count = (gatePolls.get(pr) ?? 0) + 1;
        gatePolls.set(pr, count);
        if (count <= gateState.pendingPolls) {
          send(res, 200, { projectStatus: { status: "NONE", conditions: [] } });
          return;
        }
        if (gateState.finalStatus === "OK") {
          send(res, 200, { projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", comparator: "LT", errorThreshold: "80", actualValue: "92.0" }] } });
        } else {
          send(res, 200, { projectStatus: { status: "ERROR", conditions: [{ metricKey: "new_coverage", status: "ERROR", comparator: "LT", errorThreshold: "80", actualValue: "41.0" }] } });
        }
        return;
      }
      send(res, 200, { projectStatus: { status: mainStatus, conditions: mainStatus === "OK" ? [{ metricKey: "new_coverage", status: "OK", comparator: "LT", errorThreshold: "80", actualValue: "90.0" }] : [] } });
      return;
    }
    send(res, 404, { errors: [{ msg: "not found" }] });
  };

  const server = createServer(handler);
  await new Promise<void>((resolveReady) => server.listen(0, "127.0.0.1", resolveReady));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("fake sonar did not bind");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    gatePolls,
    resolved,
    setPullRequestGate(update) {
      if (update.pendingPolls !== undefined) gateState.pendingPolls = update.pendingPolls;
      if (update.finalStatus !== undefined) gateState.finalStatus = update.finalStatus;
    },
    close: () => new Promise<void>((resolveClose) => server.close(() => resolveClose())),
  };
}

export interface TestOptions {
  readonly overrides?: Record<string, string | undefined>;
  readonly configOverrides?: Partial<OwlshiftConfig>;
}

/** Environment for a keyless crew run: echo model, fake Tirion, fake GitHub, fake SonarQube URL. */
export function crewEnv(repoRoot: string, sonarUrl: string, overrides: Record<string, string | undefined> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    OWLSHIFT_REPO_ROOT: repoRoot,
    OWLSHIFT_REPO: "nuomi8-ai/owlshift",
    OWLSHIFT_BASE_BRANCH: "main",
    SONAR_HOST_URL: sonarUrl,
    SONAR_ORGANIZATION: "nuomi8-ai",
    SONAR_PROJECT_KEY: "nuomi8-ai_owlshift",
    SONAR_TOKEN: "test-token",
    OWLSHIFT_GITHUB_MODE: "fake",
    OWLSHIFT_MODEL: "echo",
    TIRION_CMD: FAKE_TIRION,
    FAKE_TIRION_FIXES: FAKE_TIRION_FIXES,
    OWLSHIFT_TEST_COMMAND: "node --test test/*.test.js",
    OWLSHIFT_TEST_TIMEOUT_MS: "60000",
    OWLSHIFT_TIRION_TIMEOUT_MS: "30000",
    OWLSHIFT_GATE_POLL_MS: "10",
    OWLSHIFT_GATE_TIMEOUT_MS: "5000",
    OWLSHIFT_MAX_ISSUES_PER_ROUND: "2",
    OWLSHIFT_MAX_ISSUES_PER_NIGHT: "3",
    OWLSHIFT_ROUND_MINUTES: "1",
    OWLSHIFT_DURATION_HOURS: "0.01",
    OWLSHIFT_ONCE: "true",
    OWLSHIFT_ECHO: "false",
    OWLSHIFT_AUTO_MERGE: "low-risk",
    OWLSHIFT_DRY_RUN: "false",
    ...overrides,
  };
  return env;
}

export function crewConfig(repoRoot: string, sonarUrl: string, overrides: Record<string, string | undefined> = {}, configOverrides: Partial<OwlshiftConfig> = {}): OwlshiftConfig {
  return loadConfig(crewEnv(repoRoot, sonarUrl, overrides), configOverrides);
}

export function readLog(runsDir: string): string {
  const file = join(runsDir, "night-shift.log");
  return existsSync(file) ? readFileSync(file, "utf8") : "";
}
