/** Git plumbing for the night crew: one worktree + branch per issue, commits, pushes. */
import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { safeKey } from "./state.ts";

export interface CommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  readonly durationMs: number;
}

export interface RunCommandOptions {
  readonly cwd?: string;
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly input?: string;
}

/** Run a program without a shell; never throws on a non-zero exit code. */
export function runCommand(command: string, args: readonly string[], options: RunCommandOptions = {}): Promise<CommandResult> {
  const startedAt = Date.now();
  return new Promise((resolve) => {
    const child = execFile(
      command,
      args,
      {
        cwd: options.cwd,
        env: options.env,
        timeout: options.timeoutMs ?? 120_000,
        maxBuffer: 20 * 1024 * 1024,
        encoding: "utf8",
      },
      (error, stdout, stderr) => {
        const code = error && typeof (error as NodeJS.ErrnoException & { code?: unknown }).code === "number"
          ? ((error as unknown as { code: number }).code)
          : error
            ? 1
            : 0;
        resolve({
          code,
          stdout: String(stdout ?? ""),
          stderr: String(stderr ?? (error ? error.message : "")),
          durationMs: Date.now() - startedAt,
        });
      },
    );
    if (options.input !== undefined) {
      child.stdin?.end(options.input, "utf8");
    }
  });
}

export function git(repoDir: string, args: readonly string[], options: { env?: NodeJS.ProcessEnv; timeoutMs?: number } = {}): Promise<CommandResult> {
  return runCommand("git", ["-C", repoDir, ...args], options);
}

export async function gitVersion(): Promise<string> {
  const result = await runCommand("git", ["--version"]);
  return result.stdout.trim();
}

/** Resolve a ref to a commit sha, or null when it does not exist. */
export async function revParse(repoDir: string, ref: string): Promise<string | null> {
  const result = await git(repoDir, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]);
  return result.code === 0 ? result.stdout.trim() : null;
}

export async function currentBranch(repoDir: string): Promise<string> {
  const result = await git(repoDir, ["rev-parse", "--abbrev-ref", "HEAD"]);
  return result.stdout.trim();
}

export async function defaultBaseRef(repoRoot: string, baseBranch: string): Promise<string> {
  const remoteRef = `origin/${baseBranch}`;
  if (await revParse(repoRoot, remoteRef)) return remoteRef;
  if (await revParse(repoRoot, baseBranch)) return baseBranch;
  return "HEAD";
}

export interface WorktreeInfo {
  readonly ok: boolean;
  readonly issueKey: string;
  readonly branch: string;
  readonly worktree: string;
  readonly baseRef?: string;
  readonly reused: boolean;
  readonly error?: string;
}

export function branchNameFor(issueKey: string): string {
  return `owlshift/${safeKey(issueKey).slice(0, 80)}`;
}

export function worktreePathFor(worktreeRoot: string, issueKey: string): string {
  return join(worktreeRoot, safeKey(issueKey));
}

/**
 * Make sure the issue has its own git worktree on its own branch. Safe to call
 * again after a crash: an existing worktree or branch is reused, never recreated.
 */
export async function ensureWorktree(options: {
  readonly repoRoot: string;
  readonly worktreeRoot: string;
  readonly issueKey: string;
  readonly branch?: string;
  readonly baseBranch: string;
}): Promise<WorktreeInfo> {
  const branch = options.branch ?? branchNameFor(options.issueKey);
  const worktree = worktreePathFor(options.worktreeRoot, options.issueKey);

  if (existsSync(join(worktree, ".git"))) {
    const branchNow = await currentBranch(worktree);
    if (branchNow !== branch) {
      const checkout = await git(worktree, ["checkout", branch]);
      if (checkout.code !== 0) {
        return { ok: false, issueKey: options.issueKey, branch, worktree, reused: true, error: `worktree is on ${branchNow}, checkout ${branch} failed: ${checkout.stderr.trim()}` };
      }
    }
    return { ok: true, issueKey: options.issueKey, branch, worktree, reused: true, baseRef: `origin/${options.baseBranch}` };
  }

  const baseRef = await defaultBaseRef(options.repoRoot, options.baseBranch);
  let result: CommandResult;
  if (await revParse(options.repoRoot, branch)) {
    result = await git(options.repoRoot, ["worktree", "add", worktree, branch]);
  } else {
    result = await git(options.repoRoot, ["worktree", "add", "-b", branch, worktree, baseRef]);
  }
  if (result.code !== 0) {
    return { ok: false, issueKey: options.issueKey, branch, worktree, reused: false, error: result.stderr.trim() || result.stdout.trim() };
  }
  return { ok: true, issueKey: options.issueKey, branch, worktree, reused: false, baseRef };
}

export interface DiffSummary {
  readonly filesChanged: number;
  readonly files: readonly string[];
  readonly stat: string;
  readonly patch: string;
}

/** Stage everything in the worktree and describe the change against HEAD. */
export async function collectDiff(worktree: string): Promise<DiffSummary> {
  await git(worktree, ["add", "-A"]);
  const names = await git(worktree, ["diff", "--cached", "--name-only"]);
  const stat = await git(worktree, ["diff", "--cached", "--stat"]);
  const patch = await git(worktree, ["diff", "--cached", "--no-color"]);
  const files = names.stdout.split("\n").map((line) => line.trim()).filter(Boolean);
  return { filesChanged: files.length, files, stat: stat.stdout.trim(), patch: patch.stdout };
}

export interface CommitResult {
  readonly committed: boolean;
  readonly sha?: string;
  readonly files: number;
  readonly message?: string;
}

/** Commit everything staged in the worktree under the owlshift bot identity. */
export async function commitAll(worktree: string, message: string): Promise<CommitResult> {
  await git(worktree, ["add", "-A"]);
  const staged = await git(worktree, ["diff", "--cached", "--quiet"]);
  if (staged.code === 0) return { committed: false, files: 0 };
  const names = await git(worktree, ["diff", "--cached", "--name-only"]);
  const files = names.stdout.split("\n").filter(Boolean).length;
  const result = await git(worktree, [
    "-c", "user.name=owlshift-bot",
    "-c", "user.email=owlshift-bot@users.noreply.github.com",
    "commit", "-m", message,
  ]);
  if (result.code !== 0) {
    return { committed: false, files, message: result.stderr.trim() || result.stdout.trim() };
  }
  const sha = await revParse(worktree, "HEAD");
  return { committed: true, ...(sha ? { sha } : {}), files };
}

/** Push the worktree's HEAD to `branch` on origin. The token is passed via env-scoped git config. */
export async function pushBranch(worktree: string, branch: string, options: { token?: string } = {}): Promise<{ ok: boolean; error?: string }> {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  if (options.token) {
    const basic = Buffer.from(`x-access-token:${options.token}`).toString("base64");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = "http.https://github.com/.extraheader";
    env.GIT_CONFIG_VALUE_0 = `AUTHORIZATION: basic ${basic}`;
  }
  const result = await git(worktree, ["push", "-u", "origin", `HEAD:refs/heads/${branch}`], { env, timeoutMs: 300_000 });
  if (result.code !== 0) {
    const stderr = (result.stderr || result.stdout).replace(options.token ?? "\u0000", "[redacted]");
    return { ok: false, error: stderr.trim().slice(0, 800) };
  }
  return { ok: true };
}

/** Remove a worktree (used by tests and by `owlshift doctor --prune`). */
export async function removeWorktree(repoRoot: string, worktree: string): Promise<void> {
  await git(repoRoot, ["worktree", "remove", "--force", worktree]);
  await git(repoRoot, ["worktree", "prune"]);
}
