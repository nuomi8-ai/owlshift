/** The NightRunner: rounds of triage → Tirion fixes → gated PRs, over a shift of ≥6 hours. */
import { FileMemoryStore, createProviderFromModel, runAgent, type AgentSpec } from "@future-agi/omega-core";
import {
  createAgentSpecs,
  deterministicScoutPlan,
  parseScoutPlan,
  parseScribeReport,
  scoutPrompt,
  scribePrompt,
  type AgentSpecs,
  type ScoutCandidate,
  type ScoutPick,
} from "./agents.ts";
import { eventsFile, logFile, memoryFile, type OwlshiftConfig } from "./config.ts";
import { createGitHubClient, type GitHubClient } from "./github.ts";
import { branchNameFor } from "./gitops.ts";
import { createLogger, type Logger } from "./logger.ts";
import { renderMorningReport, writeMorningReport } from "./report.ts";
import { describeGate, SonarClient, type SonarGateResult, type SonarIssue } from "./sonar.ts";
import { Ledger, loadCheckpoint, writeJsonAtomic, type IssueState } from "./state.ts";
import { readWorkorder, workorderPath, type IssueWorkorder } from "./tools.ts";
import { runIssueWorkflow, type IssueRunResult, type IssueShiftInput } from "./workflow.ts";

export interface NightDeps {
  readonly sonar?: SonarClient;
  readonly github?: GitHubClient;
  readonly memory?: { put(record: { scope: "workspace"; workspaceId: string; content: string; tags: string[]; importance: number }): Promise<unknown> };
  readonly now?: () => Date;
  readonly sleep?: (ms: number) => Promise<void>;
  readonly runIssue?: (options: { ctx: Parameters<typeof runIssueWorkflow>[0]["ctx"]; agents: AgentSpecs; input: IssueShiftInput; logger: Logger }) => Promise<IssueRunResult>;
}

export interface NightSummary {
  readonly rounds: number;
  readonly heartbeats: number;
  readonly crashesRecovered: number;
  readonly startedAt: string;
  readonly endedAt: string;
  readonly issues: readonly IssueState[];
  readonly mainGate: SonarGateResult | null;
  readonly reportFile: string;
}

function toShiftInput(workorder: IssueWorkorder): IssueShiftInput {
  const location = workorder.line ? `${workorder.component}:${workorder.line}` : workorder.component;
  return {
    issueKey: workorder.issueKey,
    rule: workorder.rule,
    type: workorder.type,
    severity: workorder.severity,
    component: workorder.component,
    location,
    ...(workorder.line !== undefined ? { line: workorder.line } : {}),
    message: workorder.message,
  };
}

export class NightRunner {
  readonly config: OwlshiftConfig;
  readonly logger: Logger;
  readonly agents: AgentSpecs;
  readonly ledger: Ledger;
  private readonly deps: NightDeps;
  private readonly sonar: SonarClient;
  private readonly github: GitHubClient;
  private readonly memory: { put(record: { scope: "workspace"; workspaceId: string; content: string; tags: string[]; importance: number }): Promise<unknown> };
  private readonly now: () => Date;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(config: OwlshiftConfig, deps: NightDeps = {}) {
    this.config = config;
    this.deps = deps;
    this.logger = createLogger({ logFile: logFile(config), eventsFile: eventsFile(config), echo: config.echo });
    this.agents = createAgentSpecs(config.model);
    this.ledger = new Ledger(config.runsDir);
    this.now = deps.now ?? (() => new Date());
    this.sleep = deps.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
    this.sonar = deps.sonar ?? new SonarClient({ hostUrl: config.sonarHostUrl, token: config.sonarToken, organization: config.sonarOrganization });
    this.github = deps.github ?? createGitHubClient({
      mode: config.githubMode,
      token: config.githubToken,
      ...(process.env.OWLSHIFT_FAKE_GITHUB_FILE ? { fakeFile: process.env.OWLSHIFT_FAKE_GITHUB_FILE } : {}),
    });
    this.memory = deps.memory ?? new FileMemoryStore(memoryFile(config));
  }

  private crewContext() {
    return {
      config: this.config,
      logger: this.logger,
      sonar: this.sonar,
      github: this.github,
      memory: this.memory,
      now: this.now,
      sleep: this.sleep,
    };
  }

  /** One model call through Omega's runAgent; failures become an empty answer so the crew falls back to rules. */
  private async modelText(spec: AgentSpec, prompt: string, tag: string, issueKey?: string): Promise<string> {
    // The offline "echo" model only repeats the prompt; the rule-based fallbacks are the real answer.
    if (this.config.model === "echo") return "";
    try {
      const providers = [createProviderFromModel(this.config.model)];
      const result = await runAgent(spec, prompt, {
        ...(providers ? { providers } : {}),
        memory: this.memory as never,
      });
      return typeof result.content === "string" ? result.content : JSON.stringify(result.content);
    } catch (error) {
      this.logger.line(tag, "⚠ model call failed — using the deterministic fallback", {
        ...(issueKey ? { issue: issueKey } : {}),
        error: (error instanceof Error ? error.message : String(error)).slice(0, 160),
      });
      return "";
    }
  }

  async start(): Promise<NightSummary> {
    const { config } = this;
    const startedAt = this.now();
    const deadline = startedAt.getTime() + config.durationMs;
    this.logger.line("shift", "Owlshift night shift starting", {
      project: config.sonarProjectKey,
      repo: `${config.owner}/${config.repo}`,
      model: config.model,
      hours: (config.durationMs / 3_600_000).toFixed(1),
      autoMerge: config.autoMerge,
      dryRun: config.dryRun,
      pid: process.pid,
    });

    // ── Boot: pick up work a crash or a pulled plug left behind ────────────────
    let crashesRecovered = 0;
    for (const state of this.ledger.pending()) {
      if (state.status !== "in_progress") continue;
      const saved = loadCheckpoint(config.runsDir, state.issueKey);
      if (saved?.checkpoint && saved.checkpoint.phase !== "finished") {
        crashesRecovered += 1;
        this.logger.line("recover", `found an unfinished work order after a crash: ${state.issueKey}`, {
          issue: state.issueKey,
          superstep: saved.checkpoint.superstep,
          completed: saved.checkpoint.completedNodeIds.join(","),
          next: saved.checkpoint.nextNodeIds.join(","),
        });
      }
    }
    if (crashesRecovered > 0) {
      this.logger.line("recover", `${crashesRecovered} work order(s) will resume from their last checkpoint`);
    }

    let rounds = 0;
    let heartbeats = 0;
    let mainGate: SonarGateResult | null = null;

    for (;;) {
      rounds += 1;
      this.logger.line("round", `round ${rounds} starting`, { pending: this.ledger.pending().length });
      await this.scoutRound(rounds);
      await this.processQueue();
      mainGate = await this.checkMainGate();
      heartbeats += 1;
      this.logger.line("heartbeat", `round ${rounds} done — crew alive`, {
        pending: this.ledger.pending().length,
        mainGate: mainGate?.status ?? "unknown",
      });
      if (config.once) break;
      const nowMs = this.now().getTime();
      if (nowMs >= deadline) break;
      const wait = Math.min(config.roundIntervalMs, deadline - nowMs);
      const waitLabel = wait >= 60_000 ? `${Math.round(wait / 60_000)} min` : `${(wait / 1000).toFixed(1)} s`;
      this.logger.line("sleep", `next round in ${waitLabel} at ${new Date(nowMs + wait).toISOString()}`);
      await this.sleep(wait);
    }

    const endedAt = this.now();
    const reportFile = await this.writeReport({ rounds, heartbeats, crashesRecovered, startedAt, endedAt, mainGate });
    this.logger.line("report", "morning report written", { file: reportFile, rounds, heartbeats });
    return {
      rounds,
      heartbeats,
      crashesRecovered,
      startedAt: startedAt.toISOString(),
      endedAt: endedAt.toISOString(),
      issues: this.ledger.all(),
      mainGate,
      reportFile,
    };
  }

  // ── Scout: list, triage, enqueue ────────────────────────────────────────────

  async scoutRound(round: number): Promise<ScoutPick[]> {
    const { config, logger } = this;
    if (!config.scout) {
      logger.line("scout", "scouting disabled for this run — working the existing queue only");
      return [];
    }
    const remainingBudget = config.maxIssuesPerNight - this.ledger.all().length;
    if (remainingBudget <= 0) {
      logger.line("scout", "issue budget for this night is used up", { total: this.ledger.all().length });
      return [];
    }
    let issues: SonarIssue[];
    try {
      issues = await this.sonar.listIssues({ projectKey: config.sonarProjectKey, resolved: false, pageSize: 100, maxPages: 3 });
    } catch (error) {
      logger.line("scout", "⚠ could not list SonarQube issues — keeping the current queue", { error: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
      return [];
    }
    const fresh = issues.filter((issue) => !this.ledger.has(issue.key));
    logger.line("triage", `triage ${issues.length} open issues, ${fresh.length} not yet attempted`, { round, open: issues.length, fresh: fresh.length });
    if (fresh.length === 0) return [];

    const candidates: ScoutCandidate[] = fresh.map((issue) => ({
      issueKey: issue.key,
      rule: issue.rule,
      type: issue.type,
      severity: issue.severity,
      component: issue.component,
      ...(issue.line !== undefined ? { line: issue.line } : {}),
      message: issue.message,
    }));
    const limit = Math.min(config.maxIssuesPerRound, remainingBudget);
    const alreadyTried = this.ledger.all().map((state) => state.issueKey);
    const hints = this.ledger
      .all()
      .filter((state) => state.outcome)
      .slice(-5)
      .map((state) => `${state.issueKey}: ${state.status} — ${state.outcome?.summary ?? ""}`);

    let picks: ScoutPick[] | null = null;
    const reply = await this.modelText(this.agents.scout, scoutPrompt(candidates, hints, limit), "scout");
    picks = reply ? parseScoutPlan(reply, candidates, limit) : null;
    const source = picks ? "scout-agent" : "rule-fallback";
    if (!picks) picks = deterministicScoutPlan(candidates, { alreadyTried, limit });

    const byKey = new Map(candidates.map((candidate) => [candidate.issueKey, candidate]));
    const queued: ScoutPick[] = [];
    for (const pick of picks) {
      const candidate = byKey.get(pick.issueKey);
      if (!candidate) continue;
      const branch = branchNameFor(pick.issueKey);
      const workorder: IssueWorkorder = {
        issueKey: pick.issueKey,
        rule: candidate.rule,
        type: candidate.type,
        severity: candidate.severity,
        component: candidate.component,
        ...(candidate.line !== undefined ? { line: candidate.line } : {}),
        message: candidate.message,
        branch,
        createdAt: this.now().toISOString(),
      };
      writeJsonAtomic(workorderPath(config, pick.issueKey), workorder);
      this.ledger.upsert(pick.issueKey, {
        status: "queued",
        attempts: 0,
        rule: candidate.rule,
        type: candidate.type,
        severity: candidate.severity,
        component: candidate.component,
        ...(candidate.line !== undefined ? { line: candidate.line } : {}),
        branch,
        lastStep: "triage",
      });
      queued.push(pick);
      logger.line("triage", `queued ${pick.issueKey} (${pick.risk} risk, score ${pick.score})`, { issue: pick.issueKey, rule: candidate.rule, risk: pick.risk, source });
    }
    if (queued.length === 0) logger.line("triage", "scout found nothing safe to fix this round");
    return queued;
  }

  // ── Work the queue: resume or start each issue's checkpointed workflow ──────

  async processQueue(): Promise<void> {
    const { config, logger } = this;
    for (const state of this.ledger.pending()) {
      // Skip work orders that only got queued after the per-round cap was reached; they wait for the next round.
      if (state.status === "queued" && state.attempts >= config.maxAttemptsPerIssue) {
        this.ledger.upsert(state.issueKey, {
          status: "skipped",
          lastStep: "queue",
          outcome: { status: "skipped", summary: "attempt limit reached", reason: "maxAttemptsPerIssue" },
        });
        continue;
      }
      const workorder = readWorkorder(config, state.issueKey);
      if (!workorder) {
        logger.line("work", `✗ no workorder for ${state.issueKey} — skipping`, { issue: state.issueKey });
        this.ledger.upsert(state.issueKey, { status: "failed", outcome: { status: "failed", summary: "workorder missing on disk" } });
        continue;
      }
      const saved = loadCheckpoint(config.runsDir, state.issueKey);
      const resuming = Boolean(saved?.checkpoint && saved.checkpoint.phase !== "finished");
      if (!resuming) {
        this.ledger.upsert(state.issueKey, { status: "in_progress", attempts: state.attempts + 1, lastStep: "workflow" });
      }
      const input = toShiftInput(workorder);
      const runIssue = this.deps.runIssue ?? runIssueWorkflow;
      try {
        const result = await runIssue({ ctx: this.crewContext(), agents: this.agents, input, logger });
        const after = this.ledger.get(state.issueKey);
        if (result.status === "succeeded") {
          logger.line("work", `${state.issueKey} workflow finished: ${after?.status ?? "unknown"}`, { issue: state.issueKey, status: after?.status ?? "unknown", resumed: result.resumed });
        } else if (!after || !["merged", "needs_review", "failed", "skipped"].includes(after.status)) {
          const summary = `workflow ended ${result.status}`;
          this.ledger.upsert(state.issueKey, { status: "failed", lastStep: "workflow", outcome: { status: "failed", summary } });
          logger.line("work", `✗ ${state.issueKey} workflow ended ${result.status}`, { issue: state.issueKey });
        }
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.line("work", `✗ ${state.issueKey} workflow threw: ${message.slice(0, 200)}`, { issue: state.issueKey });
        const after = this.ledger.get(state.issueKey);
        if (after?.status === "in_progress" && after.attempts < config.maxAttemptsPerIssue) {
          logger.line("work", `will retry ${state.issueKey} next round (attempt ${after.attempts}/${config.maxAttemptsPerIssue})`, { issue: state.issueKey });
        } else {
          this.ledger.upsert(state.issueKey, { status: "failed", lastStep: "workflow", outcome: { status: "failed", summary: message.slice(0, 200) } });
        }
      }
    }
  }

  async checkMainGate(): Promise<SonarGateResult | null> {
    try {
      const gate = await this.sonar.getBranchGate({ projectKey: this.config.sonarProjectKey, branch: this.config.baseBranch });
      this.logger.line("gate", `sonarqube quality gate (${this.config.baseBranch}): ${gate.passed ? "PASSED" : gate.status}`, { status: gate.status, detail: describeGate(gate) });
      return gate;
    } catch (error) {
      this.logger.line("gate", "⚠ could not read the main branch quality gate", { error: (error instanceof Error ? error.message : String(error)).slice(0, 160) });
      return null;
    }
  }

  // ── Morning report (Scribe) ─────────────────────────────────────────────────

  async writeReport(input: {
    readonly rounds: number;
    readonly heartbeats: number;
    readonly crashesRecovered: number;
    readonly startedAt: Date;
    readonly endedAt: Date;
    readonly mainGate: SonarGateResult | null;
  }): Promise<string> {
    const { config, logger } = this;
    const issues = this.ledger.all();
    const compact = issues.map((state) => ({
      issueKey: state.issueKey,
      rule: state.rule,
      type: state.type,
      severity: state.severity,
      status: state.status,
      summary: state.outcome?.summary ?? "",
      reason: state.outcome?.reason ?? "",
      pr: state.prNumber,
      gate: state.outcome?.gateStatus,
    }));
    let narrative: string | undefined;
    try {
      const reply = await this.modelText(
        this.agents.scribe,
        scribePrompt({ date: input.endedAt.toISOString().slice(0, 10), issues: compact, mainGate: input.mainGate?.status ?? "unknown", rounds: input.rounds, crashesRecovered: input.crashesRecovered }),
        "scribe",
      );
      narrative = parseScribeReport(reply) ?? undefined;
    } catch {
      narrative = undefined;
    }
    const date = input.endedAt.toISOString().slice(0, 10);
    const markdown = renderMorningReport({
      date,
      projectKey: config.sonarProjectKey,
      sonarUrl: config.sonarHostUrl,
      outcomes: issues,
      mainGate: input.mainGate,
      night: {
        startedAt: input.startedAt.toISOString(),
        endedAt: input.endedAt.toISOString(),
        rounds: input.rounds,
        heartbeats: input.heartbeats,
        crashesRecovered: input.crashesRecovered,
      },
      ...(narrative ? { narrative } : {}),
    });
    const file = writeMorningReport(config.runsDir, date, markdown);
    logger.line("scribe", "morning report composed", { file, narrative: narrative ? "agent" : "template" });
    return file;
  }
}
