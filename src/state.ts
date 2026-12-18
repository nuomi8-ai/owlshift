import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";

/** Where one issue stands in the night's ledger. */
export type IssueStatus =
  | "queued"
  | "in_progress"
  | "pr_open"
  | "gate_pending"
  | "merged"
  | "needs_review"
  | "failed"
  | "skipped";

export const PENDING_STATUSES: readonly IssueStatus[] = ["queued", "in_progress", "pr_open", "gate_pending"];
export const TERMINAL_STATUSES: readonly IssueStatus[] = ["merged", "needs_review", "failed", "skipped"];

export interface IssueOutcome {
  readonly status: IssueStatus;
  readonly summary: string;
  readonly prNumber?: number;
  readonly prUrl?: string;
  readonly gateStatus?: string;
  readonly testsPassed?: boolean;
  readonly filesChanged?: number;
  readonly merged?: boolean;
  readonly reason?: string;
}

export interface IssueState {
  readonly issueKey: string;
  status: IssueStatus;
  attempts: number;
  readonly title?: string;
  readonly rule?: string;
  readonly type?: string;
  readonly severity?: string;
  readonly component?: string;
  readonly line?: number;
  readonly branch?: string;
  readonly prNumber?: number;
  readonly prUrl?: string;
  readonly createdAt: string;
  updatedAt: string;
  readonly lastStep?: string;
  readonly outcome?: IssueOutcome;
}

export interface LedgerFile {
  readonly version: 1;
  updatedAt: string;
  readonly issues: Record<string, IssueState>;
}

export interface SavedCheckpoint {
  readonly savedAt: string;
  readonly checkpoint: AgentWorkflowCheckpoint;
}

/** Filesystem-safe name for an issue key. SonarQube keys contain `:` and `-`. */
export function safeKey(issueKey: string): string {
  const cleaned = issueKey.replace(/[^a-zA-Z0-9._-]/g, "_");
  return cleaned.length > 120 ? cleaned.slice(0, 120) : cleaned;
}

export function ensureDir(dir: string): void {
  mkdirSync(dir, { recursive: true });
}

/** Write JSON through a temp file + rename so a SIGKILL mid-write keeps the previous file whole. */
export function writeJsonAtomic(file: string, data: unknown): void {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, "utf8");
  renameSync(tmp, file);
}

export function writeTextAtomic(file: string, text: string): void {
  ensureDir(dirname(file));
  const tmp = `${file}.${process.pid}.tmp`;
  writeFileSync(tmp, text, "utf8");
  renameSync(tmp, file);
}

export function readJsonFile<T>(file: string): T | undefined {
  if (!existsSync(file)) return undefined;
  try {
    return JSON.parse(readFileSync(file, "utf8")) as T;
  } catch {
    return undefined;
  }
}

export function appendJsonl(file: string, record: unknown): void {
  ensureDir(dirname(file));
  appendFileSync(file, `${JSON.stringify(record)}\n`, "utf8");
}

export function readJsonl<T = unknown>(file: string): T[] {
  if (!existsSync(file)) return [];
  return readFileSync(file, "utf8")
    .split("\n")
    .filter((line) => line.trim().length > 0)
    .map((line) => JSON.parse(line) as T);
}

/** One directory per issue holds every artifact of that issue's shift. */
export function issueDir(runsDir: string, issueKey: string): string {
  return join(runsDir, "state", "issues", safeKey(issueKey));
}

export function checkpointPath(runsDir: string, issueKey: string): string {
  return join(issueDir(runsDir, issueKey), "checkpoint.json");
}

export function journalPath(runsDir: string, issueKey: string): string {
  return join(issueDir(runsDir, issueKey), "journal.jsonl");
}

/** Persist the newest Omega workflow checkpoint. The runner awaits this before the next step starts. */
export function saveCheckpoint(runsDir: string, issueKey: string, checkpoint: AgentWorkflowCheckpoint): string {
  const file = checkpointPath(runsDir, issueKey);
  writeJsonAtomic(file, { savedAt: new Date().toISOString(), checkpoint } satisfies SavedCheckpoint);
  appendJsonl(join(runsDir, "checkpoints.jsonl"), {
    ts: new Date().toISOString(),
    issueKey,
    superstep: checkpoint.superstep,
    phase: checkpoint.phase,
    completed: checkpoint.completedNodeIds,
    next: checkpoint.nextNodeIds,
  });
  return file;
}

export function loadCheckpoint(runsDir: string, issueKey: string): SavedCheckpoint | undefined {
  const saved = readJsonFile<SavedCheckpoint>(checkpointPath(runsDir, issueKey));
  if (!saved?.checkpoint) return undefined;
  return saved;
}

export function clearCheckpoint(runsDir: string, issueKey: string): void {
  const file = checkpointPath(runsDir, issueKey);
  if (existsSync(file)) writeJsonAtomic(file, { clearedAt: new Date().toISOString() });
}

/** The night's ledger: one small JSON file that survives restarts and tells the crew what is left. */
export class Ledger {
  readonly file: string;
  private data: LedgerFile;

  constructor(runsDir: string) {
    this.file = join(runsDir, "state", "ledger.json");
    this.data = readJsonFile<LedgerFile>(this.file) ?? { version: 1, updatedAt: new Date().toISOString(), issues: {} };
    this.data.issues ??= {};
  }

  /** Re-read the ledger file so several Ledger instances (night loop + workflow tools) never lose an update. */
  private reload(): void {
    const fresh = readJsonFile<LedgerFile>(this.file);
    if (fresh?.issues) this.data = fresh;
  }

  all(): IssueState[] {
    this.reload();
    return Object.values(this.data.issues);
  }

  get(issueKey: string): IssueState | undefined {
    this.reload();
    return this.data.issues[issueKey];
  }

  /** Issue keys that still need work: queued, or interrupted mid-flight by a crash. */
  pending(): IssueState[] {
    return this.all().filter((state) => PENDING_STATUSES.includes(state.status));
  }

  has(issueKey: string): boolean {
    this.reload();
    return Object.prototype.hasOwnProperty.call(this.data.issues, issueKey);
  }

  upsert(issueKey: string, patch: Partial<IssueState>): IssueState {
    this.reload();
    const existing = this.data.issues[issueKey];
    const now = new Date().toISOString();
    const next: IssueState = {
      issueKey,
      status: patch.status ?? existing?.status ?? "queued",
      attempts: patch.attempts ?? existing?.attempts ?? 0,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      ...(existing ?? {}),
      ...patch,
      issueKey,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    this.data.issues[issueKey] = next;
    this.save();
    return next;
  }

  save(): void {
    const snapshot: LedgerFile = {
      version: 1,
      updatedAt: new Date().toISOString(),
      issues: this.data.issues,
    };
    writeJsonAtomic(this.file, snapshot);
  }
}
