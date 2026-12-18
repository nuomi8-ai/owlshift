import { isAbsolute, join, resolve } from "node:path";

export type AutoMergeMode = "low-risk" | "never" | "always";
export type GitHubMode = "live" | "fake";

export interface OwlshiftConfig {
  /** Working copy of the repository the crew works on. Defaults to the current directory. */
  readonly repoRoot: string;
  /** GitHub `owner/repo` that pull requests are opened on. */
  readonly owner: string;
  readonly repo: string;
  readonly baseBranch: string;
  /** `runs/` — the readable night log, ledger, checkpoints, reports. Committed to the repo. */
  readonly runsDir: string;
  /** `.owlshift/worktrees/` — one git worktree per issue being fixed. Never committed. */
  readonly worktreeRoot: string;

  // SonarQube Cloud
  readonly sonarHostUrl: string;
  readonly sonarOrganization: string;
  readonly sonarProjectKey: string;
  readonly sonarToken: string;

  // GitHub
  readonly githubToken: string;
  readonly githubMode: GitHubMode;

  // Omega agents
  readonly model: string;

  // Tirion
  readonly tirionCommand: string;
  readonly tirionAccess: string;
  readonly tirionTimeoutMs: number;
  readonly tirionExtraArgs: readonly string[];

  // Verification
  readonly testCommand: string;
  readonly testTimeoutMs: number;

  // Quality gate polling
  readonly gateTimeoutMs: number;
  readonly gatePollMs: number;

  // Night schedule
  readonly durationMs: number;
  readonly roundIntervalMs: number;
  readonly maxIssuesPerRound: number;
  readonly maxIssuesPerNight: number;
  readonly maxAttemptsPerIssue: number;
  readonly autoMerge: AutoMergeMode;

  // Flags
  readonly scout: boolean;
  readonly once: boolean;
  readonly dryRun: boolean;
  readonly echo: boolean;
}

function str(env: NodeJS.ProcessEnv, name: string, fallback: string): string {
  const value = env[name];
  return value === undefined || value.trim() === "" ? fallback : value.trim();
}

function num(env: NodeJS.ProcessEnv, name: string, fallback: number): number {
  const value = env[name];
  if (value === undefined || value.trim() === "") return fallback;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}

function bool(env: NodeJS.ProcessEnv, name: string, fallback = false): boolean {
  const value = env[name];
  if (value === undefined || value.trim() === "") return fallback;
  return /^(1|true|yes|on)$/i.test(value.trim());
}

function splitRepo(repo: string): { owner: string; repo: string } {
  const [owner, name] = repo.split("/");
  if (!owner || !name) throw new Error(`OWLSHIFT_REPO must look like owner/repo, got "${repo}"`);
  return { owner, repo: name };
}

/**
 * Load the crew's configuration from the environment. Every value has a safe
 * default so `owlshift doctor` and the keyless tests can run with no `.env`.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env, overrides: Partial<OwlshiftConfig> = {}): OwlshiftConfig {
  const repoRoot = resolve(str(env, "OWLSHIFT_REPO_ROOT", process.cwd()));
  const { owner, repo } = splitRepo(str(env, "OWLSHIFT_REPO", "nuomi8-ai/owlshift"));
  const runsDirEnv = str(env, "OWLSHIFT_RUNS_DIR", "runs");
  const runsDir = isAbsolute(runsDirEnv) ? runsDirEnv : join(repoRoot, runsDirEnv);
  const worktreeRootEnv = str(env, "OWLSHIFT_WORKTREE_ROOT", ".owlshift/worktrees");
  const worktreeRoot = isAbsolute(worktreeRootEnv) ? worktreeRootEnv : join(repoRoot, worktreeRootEnv);
  const autoMergeRaw = str(env, "OWLSHIFT_AUTO_MERGE", "low-risk");
  const autoMerge: AutoMergeMode = autoMergeRaw === "never" || autoMergeRaw === "always" ? autoMergeRaw : "low-risk";
  const githubMode: GitHubMode = str(env, "OWLSHIFT_GITHUB_MODE", "live") === "fake" ? "fake" : "live";
  const extraArgs = str(env, "OWLSHIFT_TIRION_EXTRA_ARGS", "").split(/\s+/).filter(Boolean);

  const base: OwlshiftConfig = {
    repoRoot,
    owner,
    repo,
    baseBranch: str(env, "OWLSHIFT_BASE_BRANCH", "main"),
    runsDir,
    worktreeRoot,

    sonarHostUrl: str(env, "SONAR_HOST_URL", "https://sonarcloud.io").replace(/\/$/, ""),
    sonarOrganization: str(env, "SONAR_ORGANIZATION", owner),
    sonarProjectKey: str(env, "SONAR_PROJECT_KEY", `${owner}_${repo}`),
    sonarToken: str(env, "SONAR_TOKEN", ""),

    githubToken: str(env, "GITHUB_TOKEN", ""),
    githubMode,

    model: str(env, "OWLSHIFT_MODEL", "google:gemini-3.5-flash-lite"),

    tirionCommand: str(env, "TIRION_CMD", "tirion"),
    tirionAccess: str(env, "OWLSHIFT_TIRION_ACCESS", "workspace"),
    tirionTimeoutMs: num(env, "OWLSHIFT_TIRION_TIMEOUT_MS", 45 * 60 * 1000),
    tirionExtraArgs: extraArgs,

    testCommand: str(env, "OWLSHIFT_TEST_COMMAND", "npm test --silent"),
    testTimeoutMs: num(env, "OWLSHIFT_TEST_TIMEOUT_MS", 10 * 60 * 1000),

    gateTimeoutMs: num(env, "OWLSHIFT_GATE_TIMEOUT_MS", 15 * 60 * 1000),
    gatePollMs: num(env, "OWLSHIFT_GATE_POLL_MS", 10 * 1000),

    durationMs: Math.round(num(env, "OWLSHIFT_DURATION_HOURS", 6.5) * 60 * 60 * 1000),
    roundIntervalMs: Math.round(num(env, "OWLSHIFT_ROUND_MINUTES", 20) * 60 * 1000),
    maxIssuesPerRound: num(env, "OWLSHIFT_MAX_ISSUES_PER_ROUND", 2),
    maxIssuesPerNight: num(env, "OWLSHIFT_MAX_ISSUES_PER_NIGHT", 6),
    maxAttemptsPerIssue: num(env, "OWLSHIFT_MAX_ATTEMPTS", 2),
    autoMerge,

    scout: bool(env, "OWLSHIFT_SCOUT", true),
    once: bool(env, "OWLSHIFT_ONCE", false),
    dryRun: bool(env, "OWLSHIFT_DRY_RUN", false),
    echo: bool(env, "OWLSHIFT_ECHO", false),
  };

  return { ...base, ...overrides };
}

export function logFile(config: OwlshiftConfig): string {
  return join(config.runsDir, "night-shift.log");
}

export function eventsFile(config: OwlshiftConfig): string {
  return join(config.runsDir, "events.jsonl");
}

export function memoryFile(config: OwlshiftConfig): string {
  return join(config.runsDir, "state", "memory.json");
}

export function artifactsDir(config: OwlshiftConfig, issueKey: string): string {
  const safe = issueKey.replace(/[^a-zA-Z0-9._-]/g, "_");
  return join(config.runsDir, "artifacts", safe);
}
