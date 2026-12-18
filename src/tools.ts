/** Omega tools that do the night crew's work: prepare, fix with Tirion, verify, PR, gate, land. */
import { join } from "node:path";
import { tool, type ToolDefinition } from "@future-agi/omega-core";
import { artifactsDir, type OwlshiftConfig } from "./config.ts";
import { runCommand, ensureWorktree, collectDiff, commitAll, pushBranch, branchNameFor } from "./gitops.ts";
import type { GitHubClient } from "./github.ts";
import type { Logger } from "./logger.ts";
import { describeGate, type SonarClient, type SonarGateCondition, type SonarGateResult } from "./sonar.ts";
import { issueDir, Ledger, readJsonFile, writeJsonAtomic, writeTextAtomic, appendJsonl, safeKey } from "./state.ts";
import { buildTirionEnv, buildTirionPrompt, runTirion, type TirionVortex } from "./tirion.ts";
import { defaultVerdict, parseKeeperVerdict, type KeeperEvidence, type KeeperVerdict } from "./agents.ts";

export interface IssueWorkorder {
  readonly issueKey: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly component: string;
  readonly line?: number;
  readonly message: string;
  readonly branch: string;
  readonly worktree?: string;
  readonly baseRef?: string;
  readonly createdAt: string;
}

export interface FixResult {
  readonly ok: boolean;
  readonly issueKey: string;
  readonly outcome: string;
  readonly summary: string;
  readonly finalText: string;
  readonly filesChanged: number;
  readonly files: readonly string[];
  readonly durationMs: number;
  readonly vortex?: TirionVortex;
  readonly error?: string;
}

export interface VerifyResult {
  readonly ok: boolean;
  readonly passed: boolean;
  readonly exitCode: number;
  readonly durationMs: number;
  readonly summary: string;
  readonly outputTail: string;
}

export interface PrResult {
  readonly ok: boolean;
  readonly issueKey: string;
  readonly number?: number;
  readonly url?: string;
  readonly branch?: string;
  readonly title?: string;
  readonly skipped?: boolean;
  readonly reason?: string;
}

export interface GateResult {
  readonly ok: boolean;
  readonly passed: boolean;
  readonly status: string;
  readonly summary: string;
  readonly conditions: readonly SonarGateCondition[];
  readonly polls: number;
  readonly timedOut: boolean;
  readonly skipped?: boolean;
}

export interface OutcomeRecord {
  readonly issueKey: string;
  readonly status: string;
  readonly summary: string;
  readonly reason: string;
  readonly prNumber?: number;
  readonly prUrl?: string;
  readonly gateStatus?: string;
  readonly testsPassed?: boolean;
  readonly filesChanged?: number;
  readonly merged?: boolean;
  readonly morningBullets: readonly string[];
  readonly recordedAt: string;
}

/** Everything the tools share: configuration, services and the clock. */
export interface CrewContext {
  readonly config: OwlshiftConfig;
  readonly logger: Logger;
  readonly sonar: SonarClient;
  readonly github: GitHubClient;
  /** Minimal Omega memory store surface (FileMemoryStore in production). */
  readonly memory: { put(record: { scope: "workspace"; workspaceId: string; content: string; tags: string[]; importance: number }): Promise<unknown> };
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
}

function nowOf(ctx: CrewContext): Date {
  return ctx.now ? ctx.now() : new Date();
}

function sleepOf(ctx: CrewContext): (ms: number) => Promise<void> {
  return ctx.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
}

export function issueFile(config: OwlshiftConfig, issueKey: string, name: string): string {
  return join(issueDir(config.runsDir, issueKey), name);
}

export function workorderPath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "workorder.json");
}

export function readWorkorder(config: OwlshiftConfig, issueKey: string): IssueWorkorder | undefined {
  return readJsonFile<IssueWorkorder>(workorderPath(config, issueKey));
}

export function writeWorkorder(config: OwlshiftConfig, workorder: IssueWorkorder): void {
  writeJsonAtomic(workorderPath(config, workorder.issueKey), workorder);
}

export function fixResultPath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "fix-result.json");
}

function verifyResultPath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "verify-result.json");
}

function prResultPath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "pr-result.json");
}

export function gateResultPath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "gate-result.json");
}

export function outcomePath(config: OwlshiftConfig, issueKey: string): string {
  return issueFile(config, issueKey, "outcome.json");
}

function oneLine(text: string, max = 220): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat;
}

function tailLines(text: string, count: number, max = 400): string {
  return text.split("\n").map((line) => line.trim()).filter(Boolean).slice(-count).join(" | ").slice(0, max);
}

export interface IssueToolSet {
  readonly prepare_worktree: ToolDefinition;
  readonly tirion_fix: ToolDefinition;
  readonly verify_tests: ToolDefinition;
  readonly open_pull_request: ToolDefinition;
  readonly await_quality_gate: ToolDefinition;
  readonly land_outcome: ToolDefinition;
}

/**
 * Build the six Omega tools. They talk to each other only through the issue's
 * artifact files on disk, which is what makes them safe to re-run after a crash.
 */
export function createIssueTools(ctx: CrewContext): IssueToolSet {
  const { config, logger } = ctx;

  const prepare_worktree = tool({
    name: "prepare_worktree",
    description: "Create or reuse the issue's git worktree and branch. Idempotent after a crash.",
    inputSchema: { issueKey: "string" },
    annotations: { idempotent: true },
    execute: async ({ issueKey }: { issueKey: string }) => {
      const workorder = readWorkorder(config, issueKey);
      if (!workorder) {
        logger.line("prepare", `✗ no workorder for ${issueKey}`, { issue: issueKey });
        return { ok: false, issueKey, branch: "", worktree: "", reused: false, summary: "no workorder on disk" };
      }
      const info = await ensureWorktree({
        repoRoot: config.repoRoot,
        worktreeRoot: config.worktreeRoot,
        issueKey,
        branch: workorder.branch || branchNameFor(issueKey),
        baseBranch: config.baseBranch,
      });
      if (!info.ok) {
        logger.line("prepare", `✗ worktree failed for ${issueKey}`, { issue: issueKey, error: info.error ?? "unknown" });
        return { ok: false, issueKey, branch: info.branch, worktree: info.worktree, reused: info.reused, summary: info.error ?? "worktree failed" };
      }
      writeWorkorder(config, { ...workorder, branch: info.branch, worktree: info.worktree, ...(info.baseRef ? { baseRef: info.baseRef } : {}) });
      logger.line("prepare", `${info.reused ? "reusing" : "created"} worktree`, { issue: issueKey, branch: info.branch });
      return { ok: true, issueKey, branch: info.branch, worktree: info.worktree, reused: info.reused, summary: `worktree on ${info.branch}` };
    },
  });

  const tirion_fix = tool({
    name: "tirion_fix",
    description: "Hand the issue to Tirion in headless mode inside the worktree. Reuses a completed result after a crash.",
    inputSchema: { issueKey: "string", brief: "string" },
    annotations: { idempotent: true },
    execute: async ({ issueKey, brief }: { issueKey: string; brief: string }) => {
      const cached = readJsonFile<FixResult>(fixResultPath(config, issueKey));
      if (cached?.ok) {
        logger.line("fix", "reusing Tirion result from before the restart", { issue: issueKey, files: cached.filesChanged });
        return { ok: true, issueKey, outcome: cached.outcome, summary: cached.summary, filesChanged: cached.filesChanged, durationMs: cached.durationMs, error: "" };
      }
      const workorder = readWorkorder(config, issueKey);
      if (!workorder?.worktree) {
        logger.line("fix", `✗ no worktree for ${issueKey}`, { issue: issueKey });
        return { ok: false, issueKey, outcome: "failed", summary: "no worktree", filesChanged: 0, durationMs: 0, error: "no worktree" };
      }
      const prompt = buildTirionPrompt({
        issueKey,
        rule: workorder.rule,
        type: workorder.type,
        severity: workorder.severity,
        component: workorder.component,
        ...(workorder.line !== undefined ? { line: workorder.line } : {}),
        message: workorder.message,
        brief: brief && !/^Echo:/i.test(brief) ? brief : "",
        testCommand: config.testCommand,
        projectKey: config.sonarProjectKey,
        issueUrl: ctx.sonar.issueUrl(config.sonarProjectKey, issueKey),
      });
      const outDir = artifactsDir(config, issueKey);
      writeTextAtomic(join(outDir, "prompt.md"), prompt);
      logger.line("fix", "handing issue to Tirion", { issue: issueKey, cwd: workorder.worktree });
      const run = await runTirion({
        command: config.tirionCommand,
        cwd: workorder.worktree,
        prompt,
        artifactsDir: outDir,
        access: config.tirionAccess,
        timeoutMs: config.tirionTimeoutMs,
        extraArgs: config.tirionExtraArgs,
        env: buildTirionEnv(process.env),
      });
      const diff = await collectDiff(workorder.worktree);
      writeTextAtomic(join(outDir, "fix.patch"), diff.patch);
      writeTextAtomic(join(outDir, "fix.diffstat.txt"), `${diff.stat}\n`);
      const summary = run.ok ? oneLine(run.finalText || "Tirion finished the task.") : oneLine(run.error ?? "Tirion failed");
      const result: FixResult = {
        ok: run.ok,
        issueKey,
        outcome: run.outcome.status ?? (run.ok ? "completed" : "failed"),
        summary,
        finalText: run.finalText.slice(0, 8000),
        filesChanged: diff.filesChanged,
        files: diff.files,
        durationMs: run.durationMs,
        ...(run.vortex ? { vortex: run.vortex } : {}),
        ...(run.error ? { error: run.error } : {}),
      };
      writeJsonAtomic(fixResultPath(config, issueKey), result);
      logger.line("fix", `${run.ok ? "Tirion finished" : "✗ Tirion stopped"}`, {
        issue: issueKey,
        outcome: result.outcome,
        files: diff.filesChanged,
        dur: `${Math.round(run.durationMs / 1000)}s`,
        ...(run.vortex?.phase ? { vortex: run.vortex.phase } : {}),
        ...(run.error ? { error: oneLine(run.error, 120) } : {}),
      });
      return { ok: run.ok, issueKey, outcome: result.outcome, summary, filesChanged: diff.filesChanged, durationMs: run.durationMs, error: run.error ?? "" };
    },
  });

  const verify_tests = tool({
    name: "verify_tests",
    description: "Run the repository's test command inside the issue worktree and record the verdict.",
    inputSchema: { issueKey: "string" },
    annotations: { idempotent: true },
    execute: async ({ issueKey }: { issueKey: string }) => {
      const fix = readJsonFile<FixResult>(fixResultPath(config, issueKey));
      if (!fix?.ok) {
        const skipped: VerifyResult = { ok: false, passed: false, exitCode: -1, durationMs: 0, summary: "skipped: Tirion did not finish a fix", outputTail: "" };
        writeJsonAtomic(verifyResultPath(config, issueKey), skipped);
        logger.line("verify", "skipped: no successful fix to verify", { issue: issueKey });
        return { ok: false, passed: false, exitCode: -1, durationMs: 0, summary: skipped.summary, skipped: true };
      }
      const workorder = readWorkorder(config, issueKey);
      if (!workorder?.worktree) {
        return { ok: false, passed: false, exitCode: -1, durationMs: 0, summary: "no worktree", skipped: true };
      }
      logger.line("verify", "running tests", { issue: issueKey, cmd: config.testCommand });
      const run = await runCommand("sh", ["-c", config.testCommand], {
        cwd: workorder.worktree,
        timeoutMs: config.testTimeoutMs,
        env: { ...process.env, CI: "1" },
      });
      const passed = run.code === 0;
      const output = `${run.stdout}\n${run.stderr}`.trim();
      const summary = passed ? `tests passed in ${(run.durationMs / 1000).toFixed(1)}s` : tailLines(output, 3) || `tests exited ${run.code}`;
      const result: VerifyResult = { ok: passed, passed, exitCode: run.code, durationMs: run.durationMs, summary: oneLine(summary), outputTail: output.slice(-4000) };
      writeJsonAtomic(verifyResultPath(config, issueKey), result);
      logger.line("verify", passed ? "tests passed" : "✗ tests failed", { issue: issueKey, exit: run.code, dur: `${(run.durationMs / 1000).toFixed(1)}s` });
      return { ok: passed, passed, exitCode: run.code, durationMs: run.durationMs, summary: result.summary, skipped: false };
    },
  });

  const open_pull_request = tool({
    name: "open_pull_request",
    description: "Commit Tirion's change in the worktree, push the branch and open (or reuse) a pull request.",
    inputSchema: { issueKey: "string" },
    annotations: { idempotent: true },
    execute: async ({ issueKey }: { issueKey: string }) => {
      const cached = readJsonFile<PrResult>(prResultPath(config, issueKey));
      if (cached?.ok) {
        logger.line("pr", "pull request already open, reusing", { issue: issueKey, pr: cached.number ?? 0 });
        return { ok: true, issueKey, number: cached.number ?? 0, url: cached.url ?? "", summary: `PR #${cached.number ?? "?"} already open` };
      }
      const fix = readJsonFile<FixResult>(fixResultPath(config, issueKey));
      const verify = readJsonFile<VerifyResult>(verifyResultPath(config, issueKey));
      const workorder = readWorkorder(config, issueKey);
      const skip = (reason: string): PrResult => {
        const skipped: PrResult = { ok: false, issueKey, skipped: true, reason };
        writeJsonAtomic(prResultPath(config, issueKey), skipped);
        logger.line("pr", `skipped: ${reason}`, { issue: issueKey });
        return skipped;
      };
      if (!fix?.ok) return { ...skip("no successful fix"), summary: "no successful fix" };
      if (!verify?.passed) return { ...skip("tests did not pass"), summary: "tests did not pass" };
      if (!workorder?.worktree || !workorder.branch) return { ...skip("no worktree"), summary: "no worktree" };
      if (fix.filesChanged === 0) return { ...skip("Tirion made no changes"), summary: "Tirion made no changes" };
      if (config.dryRun) return { ...skip("dry run"), summary: "dry run: skipped push and PR" };

      const title = `fix(sonar): ${oneLine(workorder.message, 72)} (${safeKey(issueKey)})`;
      const body = renderPrBody(ctx, workorder, fix, verify);
      const commit = await commitAll(workorder.worktree, title);
      if (!commit.committed) {
        const reason = commit.message ? `commit failed: ${commit.message}` : "nothing to commit";
        return { ...skip(reason), summary: reason };
      }
      const push = await pushBranch(workorder.worktree, workorder.branch, { token: config.githubToken });
      if (!push.ok) {
        const reason = `push failed: ${push.error ?? "unknown"}`;
        logger.line("pr", `✗ ${reason}`, { issue: issueKey });
        const failed: PrResult = { ok: false, issueKey, skipped: false, reason };
        writeJsonAtomic(prResultPath(config, issueKey), failed);
        return { ...failed, summary: reason };
      }
      let pr = await ctx.github.findOpenPullRequest({ owner: config.owner, repo: config.repo, head: workorder.branch });
      if (!pr) {
        pr = await ctx.github.createPullRequest({ owner: config.owner, repo: config.repo, head: workorder.branch, base: config.baseBranch, title, body });
      }
      const result: PrResult = { ok: true, issueKey, number: pr.number, url: pr.url, branch: workorder.branch, title };
      writeJsonAtomic(prResultPath(config, issueKey), result);
      logger.line("pr", `opened pull request #${pr.number}`, { issue: issueKey, pr: pr.number, url: pr.url, commit: commit.sha ?? "" });
      return { ok: true, issueKey, number: pr.number, url: pr.url, summary: `PR #${pr.number}` };
    },
  });

  const await_quality_gate = tool({
    name: "await_quality_gate",
    description: "Poll the SonarQube quality gate of the pull request until it passes, fails or times out. Read-only.",
    inputSchema: { issueKey: "string" },
    annotations: { readOnly: true, idempotent: true },
    execute: async ({ issueKey }: { issueKey: string }) => {
      const cached = readJsonFile<GateResult>(gateResultPath(config, issueKey));
      if (cached) {
        logger.line("gate", `reusing recorded gate result (${cached.status})`, { issue: issueKey });
        return { ok: cached.passed, passed: cached.passed, status: cached.status, summary: cached.summary, polls: cached.polls, timedOut: cached.timedOut };
      }
      const pr = readJsonFile<PrResult>(prResultPath(config, issueKey));
      const record = (result: GateResult): GateResult => {
        writeJsonAtomic(gateResultPath(config, issueKey), result);
        return result;
      };
      if (!pr?.ok || pr.number === undefined) {
        const skipped: GateResult = { ok: false, passed: false, status: "SKIPPED", summary: "no pull request to gate", conditions: [], polls: 0, timedOut: false, skipped: true };
        record(skipped);
        logger.line("gate", "skipped: no pull request", { issue: issueKey });
        return { ok: false, passed: false, status: "SKIPPED", summary: skipped.summary, polls: 0, timedOut: false, skipped: true };
      }
      const sleep = sleepOf(ctx);
      const deadline = nowOf(ctx).getTime() + config.gateTimeoutMs;
      let polls = 0;
      let last: SonarGateResult | null = null;
      let lastError = "";
      let lastLoggedStatus = "";
      for (;;) {
        polls += 1;
        try {
          last = await ctx.sonar.getPullRequestGate({ projectKey: config.sonarProjectKey, pullRequest: pr.number });
          lastError = "";
        } catch (error) {
          lastError = error instanceof Error ? error.message : String(error);
        }
        const status = last?.status ?? "UNKNOWN";
        if (status !== lastLoggedStatus) {
          logger.line("gate", `poll ${polls}: quality gate is ${status}`, { issue: issueKey, pr: pr.number });
          lastLoggedStatus = status;
        }
        if (last?.passed) {
          const result = record({ ok: true, passed: true, status: last.status, summary: describeGate(last), conditions: last.conditions, polls, timedOut: false });
          logger.line("gate", "sonarqube quality gate: PASSED", { issue: issueKey, pr: pr.number, polls });
          return { ok: true, passed: true, status: last.status, summary: result.summary, polls, timedOut: false };
        }
        if (status === "ERROR") {
          const result = record({ ok: false, passed: false, status: last?.status ?? "ERROR", summary: describeGate(last ?? { status: "ERROR", passed: false, conditions: [] }), conditions: last?.conditions ?? [], polls, timedOut: false });
          logger.line("gate", "✗ sonarqube quality gate: FAILED", { issue: issueKey, pr: pr.number, detail: result.summary });
          return { ok: false, passed: false, status: result.status, summary: result.summary, polls, timedOut: false };
        }
        if (nowOf(ctx).getTime() >= deadline) {
          const result = record({ ok: false, passed: false, status: status === "OK" ? "OK" : status, summary: lastError ? `gate polling failed: ${lastError}` : `quality gate still ${status} after ${polls} polls`, conditions: last?.conditions ?? [], polls, timedOut: true });
          logger.line("gate", "✗ quality gate did not finish in time", { issue: issueKey, pr: pr.number, polls });
          return { ok: false, passed: false, status: result.status, summary: result.summary, polls, timedOut: true };
        }
        await sleep(config.gatePollMs);
      }
    },
  });

  const land_outcome = tool({
    name: "land_outcome",
    description: "Record the outcome in the ledger and Omega memory; merge the PR if it is low-risk and the gate is green.",
    inputSchema: { issueKey: "string", keeperText: "string" },
    annotations: { idempotent: true },
    execute: async ({ issueKey, keeperText }: { issueKey: string; keeperText: string }) => {
      const workorder = readWorkorder(config, issueKey);
      const fix = readJsonFile<FixResult>(fixResultPath(config, issueKey));
      const verify = readJsonFile<VerifyResult>(verifyResultPath(config, issueKey));
      const pr = readJsonFile<PrResult>(prResultPath(config, issueKey));
      const gate = readJsonFile<GateResult>(gateResultPath(config, issueKey));

      const vortexSummary = fix?.vortex?.analysis
        ? `scope=${fix.vortex.analysis.scope ?? "?"} change=${fix.vortex.analysis.change_status ?? "?"} findings=${fix.vortex.analysis.findings ?? "?"}`
        : undefined;
      const evidence: KeeperEvidence = {
        issueKey,
        rule: workorder?.rule ?? "unknown",
        type: workorder?.type ?? "unknown",
        severity: workorder?.severity ?? "unknown",
        message: workorder?.message ?? "",
        fixOk: fix?.ok === true,
        fixSummary: fix?.summary ?? "no fix recorded",
        filesChanged: fix?.filesChanged ?? 0,
        testsPassed: verify?.passed === true,
        testSummary: verify?.summary ?? "tests not run",
        gateStatus: gate?.status ?? "NONE",
        gateSummary: gate?.summary ?? "gate not checked",
        ...(vortexSummary ? { vortexSummary } : {}),
        ...(pr?.url ? { prUrl: pr.url } : {}),
      };
      const fallback = defaultVerdict(evidence);
      const verdict: KeeperVerdict = parseKeeperVerdict(keeperText ?? "", fallback);

      let status: OutcomeRecord["status"] = "needs_review";
      let merged = false;
      let reason = verdict.reason;
      if (config.dryRun) {
        status = fix?.ok && verify?.passed ? "skipped" : "failed";
        reason = `dry run: ${fix?.ok ? (verify?.passed ? "fix and tests passed; push/PR/merge skipped" : "tests failed") : "Tirion did not finish"}`;
      } else if (!fix?.ok) {
        status = "failed";
        reason = fix?.error ?? "Tirion did not finish";
      } else if (!verify?.passed) {
        status = "failed";
        reason = `tests failed after Tirion's change: ${verify?.summary ?? "no test result"}`;
      } else if (!pr?.ok) {
        status = "failed";
        reason = pr?.reason ?? "no pull request was opened";
      } else if (!gate?.passed) {
        status = "needs_review";
        reason = gate ? `quality gate is ${gate.status}: ${gate.summary}` : "quality gate not checked";
      } else if (verdict.verdict === "reject") {
        status = "needs_review";
        reason = `Keeper rejected the change: ${verdict.reason}`;
      } else {
        const lowRisk = evidence.type === "CODE_SMELL" && ["MAJOR", "MINOR", "INFO"].includes(evidence.severity);
        const mayMerge = config.autoMerge === "always" || (config.autoMerge === "low-risk" && lowRisk);
        if (mayMerge) {
          const merge = await ctx.github.mergePullRequest({ owner: config.owner, repo: config.repo, number: pr!.number as number });
          merged = merge.merged;
          status = merge.merged ? "merged" : "needs_review";
          if (!merge.merged) reason = `merge refused by GitHub: ${merge.message}`;
        } else {
          status = "needs_review";
          reason = config.autoMerge === "never" ? "auto-merge is off; the gate is green and the PR waits for you" : `not low-risk (${evidence.type}/${evidence.severity}); the gate is green and the PR waits for you`;
        }
      }

      const outcome: OutcomeRecord = {
        issueKey,
        status,
        summary: verdict.summary,
        reason,
        ...(pr?.number !== undefined ? { prNumber: pr.number } : {}),
        ...(pr?.url ? { prUrl: pr.url } : {}),
        ...(gate?.status ? { gateStatus: gate.status } : {}),
        testsPassed: verify?.passed === true,
        filesChanged: fix?.filesChanged ?? 0,
        merged,
        morningBullets: verdict.morningBullets,
        recordedAt: nowOf(ctx).toISOString(),
      };
      writeJsonAtomic(outcomePath(config, issueKey), outcome);

      const ledger = new Ledger(config.runsDir);
      ledger.upsert(issueKey, {
        status,
        ...(pr?.number !== undefined ? { prNumber: pr.number } : {}),
        ...(pr?.url ? { prUrl: pr.url } : {}),
        lastStep: "land",
        outcome: {
          status,
          summary: outcome.summary,
          ...(pr?.number !== undefined ? { prNumber: pr.number } : {}),
          ...(pr?.url ? { prUrl: pr.url } : {}),
          ...(gate?.status ? { gateStatus: gate.status } : {}),
          testsPassed: verify?.passed === true,
          filesChanged: fix?.filesChanged ?? 0,
          merged,
          reason,
        },
      });
      appendJsonl(join(config.runsDir, "ledger.jsonl"), {
        ts: outcome.recordedAt,
        issueKey,
        status,
        rule: evidence.rule,
        type: evidence.type,
        severity: evidence.severity,
        pr: pr?.number,
        gate: gate?.status,
        merged,
        summary: outcome.summary,
      });
      try {
        await ctx.memory.put({
          scope: "workspace",
          workspaceId: config.sonarProjectKey,
          content: `Owlshift ${outcome.recordedAt}: issue ${issueKey} (${evidence.rule}, ${evidence.type}/${evidence.severity}) → ${status}. ${outcome.summary} Reason: ${reason}`,
          tags: ["owlshift", status, evidence.type, evidence.rule],
          importance: status === "merged" ? 0.6 : 0.8,
        });
      } catch (error) {
        logger.line("land", "⚠ could not write Omega memory", { issue: issueKey, error: oneLine(error instanceof Error ? error.message : String(error), 120) });
      }
      logger.line("land", `outcome recorded: ${status}${merged ? " (merged)" : ""}`, { issue: issueKey, pr: pr?.number ?? 0, gate: gate?.status ?? "" });
      return { ok: true, issueKey, status, merged, summary: outcome.summary, prNumber: pr?.number ?? 0, prUrl: pr?.url ?? "", gateStatus: gate?.status ?? "" };
    },
  });

  return { prepare_worktree, tirion_fix, verify_tests, open_pull_request, await_quality_gate, land_outcome };
}

/** The pull-request description: the SonarQube issue, what Tirion changed, and the evidence. */
export function renderPrBody(ctx: CrewContext, workorder: IssueWorkorder, fix: FixResult, verify: VerifyResult): string {
  const { config } = ctx;
  const issueUrl = ctx.sonar.issueUrl(config.sonarProjectKey, workorder.issueKey);
  const where = workorder.line ? `${workorder.component}:${workorder.line}` : workorder.component;
  const vortexLine = fix.vortex?.analysis
    ? `Tirion Vortex analysis: scope \`${fix.vortex.analysis.scope ?? "?"}\`, change status \`${fix.vortex.analysis.change_status ?? "?"}\`, findings ${fix.vortex.analysis.findings ?? "?"}`
    : "Tirion Vortex analysis: not configured for this run";
  return [
    "## SonarQube issue",
    `[${workorder.issueKey}](${issueUrl}) — rule \`${workorder.rule}\` · ${workorder.type} / ${workorder.severity} · \`${where}\``,
    "",
    `> ${workorder.message}`,
    "",
    "## What changed (by Tirion)",
    fix.summary,
    "",
    "## Evidence",
    `- Tests: ${verify.passed ? "passed" : "failed"} (exit ${verify.exitCode}) in ${(verify.durationMs / 1000).toFixed(1)}s — \`${config.testCommand}\``,
    `- Files changed: ${fix.filesChanged}${fix.files.length > 0 ? ` (${fix.files.slice(0, 6).join(", ")}${fix.files.length > 6 ? ", …" : ""})` : ""}`,
    `- ${vortexLine}`,
    `- Tirion: ${fix.outcome} in ${(fix.durationMs / 1000).toFixed(1)}s`,
    "",
    "_Opened by the Owlshift night crew (Omega + Tirion). The pull request only merges after the SonarQube quality gate is green._",
    "",
  ].join("\n");
}
