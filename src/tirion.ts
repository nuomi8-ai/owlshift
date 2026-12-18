/** Tirion CLI adapter — Owlshift hands every code change to Tirion in headless mode. */
import { spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export interface TirionVortexAnalysis {
  readonly scope?: string;
  readonly trigger?: string;
  readonly issues?: number;
  readonly findings?: number;
  readonly related?: number;
  readonly existing?: number;
  readonly change_status?: string;
  readonly analyzed_file_count?: number;
  readonly excluded?: number;
  readonly coverage_incomplete?: boolean;
}

export interface TirionVortex {
  readonly phase?: string;
  readonly message?: string;
  readonly analysis?: TirionVortexAnalysis;
}

export interface TirionOutcome {
  readonly status?: string;
  readonly reason?: string;
}

export interface TirionRunResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly signal: string | null;
  readonly timedOut: boolean;
  readonly outcome: TirionOutcome;
  readonly finalText: string;
  readonly vortex?: TirionVortex;
  readonly error?: string;
  readonly durationMs: number;
  readonly args: readonly string[];
  readonly resultFile: string;
}

export interface TirionRunOptions {
  /** Tirion executable (or a test stub with the same CLI surface). */
  readonly command: string;
  /** Directory Tirion works in — the issue's git worktree. */
  readonly cwd: string;
  /** The task prompt, sent on stdin via `--prompt -`. */
  readonly prompt: string;
  /** Where prompt.md, tirion-result.json and tirion-answer.md are written. */
  readonly artifactsDir: string;
  readonly access?: string;
  readonly timeoutMs: number;
  readonly extraArgs?: readonly string[];
  /** Complete environment for the child. Use `buildTirionEnv` to build it safely. */
  readonly env?: NodeJS.ProcessEnv;
  readonly onSpawn?: (pid: number, args: readonly string[]) => void;
}

/**
 * Environment variables Tirion may see. Secrets the crew holds for GitHub or the
 * SonarQube API are deliberately left out; Vortex gets the SonarQube token only
 * through the TIRION_VORTEX_* variables when the user configured Vortex.
 */
export const TIRION_ENV_ALLOWLIST: readonly string[] = [
  "PATH", "HOME", "TMPDIR", "TMP", "TEMP", "LANG", "LC_ALL", "TERM", "NO_COLOR", "SHELL", "USER",
  "TIRION_HOME", "TIRION_CONFIG_SET",
  "GEMINI_API_KEY", "GOOGLE_API_KEY", "OPENAI_API_KEY", "ANTHROPIC_API_KEY", "OPENROUTER_API_KEY",
  "GROQ_API_KEY", "MISTRAL_API_KEY", "DEEPSEEK_API_KEY", "XAI_API_KEY", "TOGETHER_API_KEY",
  "FIREWORKS_API_KEY", "DEEPINFRA_API_KEY", "SILICONFLOW_API_KEY", "HYPERBOLIC_API_KEY",
  "SCALEDOWN_API_KEY", "CEREBRAS_API_KEY",
];

// FAKE_TIRION_* only drives the test/demo stub (`scripts/fake-tirion.mjs`); real Tirion ignores it.
const TIRION_ENV_PREFIXES: readonly string[] = ["TIRION_", "OMEGA_", "FAKE_TIRION_"];

export function buildTirionEnv(baseEnv: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const [key, value] of Object.entries(baseEnv)) {
    if (value === undefined) continue;
    if (TIRION_ENV_ALLOWLIST.includes(key) || TIRION_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      env[key] = value;
    }
  }
  return env;
}

/** Read the small `vortex` block Tirion writes into its result JSON. */
export function parseVortex(result: Record<string, unknown>): TirionVortex | undefined {
  const raw = result.vortex;
  if (!raw || typeof raw !== "object") return undefined;
  const source = raw as Record<string, unknown>;
  const vortex: { phase?: string; message?: string; analysis?: TirionVortexAnalysis } = {};
  if (typeof source.phase === "string") vortex.phase = source.phase;
  if (typeof source.message === "string") vortex.message = source.message;
  if (source.analysis && typeof source.analysis === "object") {
    vortex.analysis = source.analysis as TirionVortexAnalysis;
  }
  return vortex;
}

interface ParsedResultFile {
  readonly final_text?: string;
  readonly outcome?: TirionOutcome;
  readonly vortex?: unknown;
  readonly structured_output?: unknown;
}

export async function runTirion(options: TirionRunOptions): Promise<TirionRunResult> {
  mkdirSync(options.artifactsDir, { recursive: true });
  const promptFile = join(options.artifactsDir, "prompt.md");
  const resultFile = join(options.artifactsDir, "tirion-result.json");
  const answerFile = join(options.artifactsDir, "tirion-answer.md");
  writeFileSync(promptFile, options.prompt, "utf8");
  if (existsSync(resultFile)) rmSync(resultFile);
  if (existsSync(answerFile)) rmSync(answerFile);

  const timeoutSeconds = Math.max(30, Math.ceil(options.timeoutMs / 1000));
  const args = [
    "--prompt", "-",
    "--format", "result-json",
    "--result-file", resultFile,
    "--output-last-message", answerFile,
    "--cd", options.cwd,
    "--access", options.access ?? "workspace",
    "--prompt-permission-mode", "fail-on-ask",
    "--timeout", String(timeoutSeconds),
    ...(options.extraArgs ?? []),
  ];

  const startedAt = Date.now();
  const child = spawn(options.command, args, {
    cwd: options.cwd,
    env: options.env ?? buildTirionEnv(process.env),
    stdio: ["pipe", "pipe", "pipe"],
  });
  if (child.pid !== undefined) options.onSpawn?.(child.pid, args);

  let stdout = "";
  let stderr = "";
  let timedOut = false;
  const cap = (current: string, chunk: string): string => (current.length > 200_000 ? current : current + chunk);
  child.stdout.on("data", (chunk: Buffer) => { stdout = cap(stdout, chunk.toString("utf8")); });
  child.stderr.on("data", (chunk: Buffer) => { stderr = cap(stderr, chunk.toString("utf8")); });
  child.stdin.on("error", () => {});
  child.stdin.end(options.prompt, "utf8");

  const killTimer = setTimeout(() => {
    timedOut = true;
    child.kill("SIGTERM");
    setTimeout(() => child.kill("SIGKILL"), 10_000).unref();
  }, options.timeoutMs);

  const exit = await new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) => {
    child.once("error", (error: NodeJS.ErrnoException) => {
      stderr += `\nspawn error: ${error.code ?? ""} ${error.message}`;
      resolve({ code: null, signal: null });
    });
    child.once("close", (code, signal) => resolve({ code, signal }));
  });
  clearTimeout(killTimer);

  let parsed: ParsedResultFile = {};
  if (existsSync(resultFile)) {
    try {
      parsed = JSON.parse(readFileSync(resultFile, "utf8")) as ParsedResultFile;
    } catch {
      parsed = {};
    }
  }
  if (!parsed.final_text && !parsed.outcome) {
    // A stub or older Tirion build may only print the result object to stdout.
    try {
      const candidate = JSON.parse(stdout.trim().split("\n").at(-1) ?? "");
      if (candidate && typeof candidate === "object") parsed = candidate as ParsedResultFile;
    } catch {
      // stdout was plain text — treated below.
    }
  }

  const outcome: TirionOutcome = parsed.outcome ?? { status: exit.code === 0 ? "completed" : "failed" };
  let finalText = typeof parsed.final_text === "string" ? parsed.final_text : "";
  if (!finalText && existsSync(answerFile)) finalText = readFileSync(answerFile, "utf8").trim();
  if (!finalText && stdout.trim().length > 0) finalText = stdout.trim().slice(-4000);

  const vortex = parsed.vortex ? parseVortex(parsed as Record<string, unknown>) : undefined;
  const ok = exit.code === 0 && !timedOut && (outcome.status ?? "completed") === "completed";
  const error = ok
    ? undefined
    : timedOut
      ? `Tirion timed out after ${Math.round(options.timeoutMs / 1000)}s`
      : `Tirion exited ${exit.code ?? exit.signal ?? "unknown"} (${outcome.status ?? "incomplete"})${stderr ? `: ${stderr.trim().split("\n").slice(-3).join(" | ")}` : ""}`;

  return {
    ok,
    exitCode: exit.code,
    signal: exit.signal,
    timedOut,
    outcome,
    finalText: finalText.trim(),
    ...(vortex ? { vortex } : {}),
    ...(error ? { error } : {}),
    durationMs: Date.now() - startedAt,
    args,
    resultFile,
  };
}

/** The instruction the crew gives Tirion for one SonarQube issue. */
export function buildTirionPrompt(input: {
  readonly issueKey: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly component: string;
  readonly line?: number;
  readonly message: string;
  readonly brief: string;
  readonly testCommand: string;
  readonly projectKey: string;
  readonly issueUrl: string;
}): string {
  const location = input.line ? `${input.component}, line ${input.line}` : input.component;
  return [
    `You are fixing exactly one SonarQube issue in this repository checkout (branch for ${input.issueKey}).`,
    "",
    "## The issue",
    `- Key: ${input.issueKey}`,
    `- Project: ${input.projectKey}`,
    `- Rule: ${input.rule}`,
    `- Type / severity: ${input.type} / ${input.severity}`,
    `- Location: ${location}`,
    `- Message: ${input.message}`,
    `- SonarQube: ${input.issueUrl}`,
    "",
    "## The crew's brief (from Scout)",
    input.brief.trim(),
    "",
    "## Rules of the night shift",
    "1. Fix this issue and nothing else. Keep the change minimal and behaviour-preserving.",
    "2. Do not touch unrelated code, formatting, or files outside the fix.",
    "3. Add or adjust a test when the fix changes behaviour.",
    `4. Run \`${input.testCommand}\` and make sure it passes before you finish.`,
    "5. Do NOT run git commit, git push, or open pull requests — the Night crew commits your work after tests pass.",
    "6. When finished, reply with a short summary: what you changed and why.",
    "",
  ].join("\n");
}
