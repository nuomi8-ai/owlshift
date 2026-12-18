/** The Omega workflow for one SonarQube issue: nine steps, checkpointed after every superstep. */
import {
  AgentWorkflowRunner,
  FileOmegaDurableTaskJournalStore,
  createOmega,
  createProviderFromModel,
  defineWorkflow,
  inputStep,
  outputStep,
  agentStep,
  toolStep,
  type AgentWorkflow,
  type AgentWorkflowStreamEvent,
} from "@future-agi/omega-core";
import type { AgentSpecs } from "./agents.ts";
import type { Logger } from "./logger.ts";
import { journalPath, loadCheckpoint, saveCheckpoint, safeKey } from "./state.ts";
import { createIssueTools, type CrewContext } from "./tools.ts";

/** Input of one issue's shift: the SonarQube issue flattened for workflow templates. */
export interface IssueShiftInput {
  readonly issueKey: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly component: string;
  readonly location: string;
  readonly line?: number;
  readonly message: string;
}

/** Step ids in execution order (one superstep each). */
export const ISSUE_STEP_IDS: readonly string[] = ["issue", "prepare", "brief", "fix", "verify", "open_pr", "gate", "keeper", "land", "done"];

export function buildIssueWorkflow(agents: AgentSpecs): AgentWorkflow {
  const workflow = defineWorkflow({
    id: "owlshift-issue-shift",
    name: "Owlshift issue shift",
    steps: [
      inputStep("issue"),
      toolStep("prepare", "prepare_worktree", {
        label: "Prepare worktree",
        description: "Create or reuse the issue's git worktree and branch.",
        arguments: { issueKey: "{{input.issueKey}}" },
        failOnError: false,
      }),
      agentStep("brief", agents.scout, {
        inline: true,
        label: "Scout brief",
        description: "Scout turns the SonarQube finding into a precise fix brief for Tirion.",
        input:
          "Write the fix brief for this SonarQube issue.\n" +
          "- Key: {{input.issueKey}}\n- Rule: {{input.rule}}\n- Type / severity: {{input.type}} / {{input.severity}}\n" +
          "- Location: {{input.location}}\n- Message: {{input.message}}\n\n" +
          "Reply with a short plain-text brief (2-4 sentences): what to change, what not to touch, and how to prove the fix with tests.",
      }),
      toolStep("fix", "tirion_fix", {
        label: "Tirion fixes it",
        description: "Run Tirion headless in the worktree with Scout's brief.",
        arguments: { issueKey: "{{input.issueKey}}", brief: "{{nodes.brief.content}}" },
        failOnError: false,
      }),
      toolStep("verify", "verify_tests", {
        label: "Run tests",
        description: "Run the repository's test command in the worktree.",
        arguments: { issueKey: "{{input.issueKey}}" },
        failOnError: false,
      }),
      toolStep("open_pr", "open_pull_request", {
        label: "Open pull request",
        description: "Commit, push and open (or reuse) the pull request.",
        arguments: { issueKey: "{{input.issueKey}}" },
        failOnError: false,
      }),
      toolStep("gate", "await_quality_gate", {
        label: "Wait for SonarQube gate",
        description: "Poll the SonarQube Cloud quality gate on the pull request.",
        arguments: { issueKey: "{{input.issueKey}}" },
        failOnError: false,
      }),
      agentStep("keeper", agents.keeper, {
        inline: true,
        label: "Keeper verdict",
        description: "Keeper decides whether the change may merge without a human.",
        input:
          "Review the evidence for SonarQube issue {{input.issueKey}} ({{input.type}} / {{input.severity}}, rule {{input.rule}}).\n" +
          "fix.ok={{nodes.fix.content.ok}} | fix.summary={{nodes.fix.content.summary}} | files.changed={{nodes.fix.content.filesChanged}}\n" +
          "tests.passed={{nodes.verify.content.passed}} | tests.summary={{nodes.verify.content.summary}}\n" +
          "pr.url={{nodes.open_pr.content.url}}\n" +
          "gate.passed={{nodes.gate.content.passed}} | gate.status={{nodes.gate.content.status}} | gate.summary={{nodes.gate.content.summary}}\n" +
          "Return the JSON verdict now.",
      }),
      toolStep("land", "land_outcome", {
        label: "Land outcome",
        description: "Record the outcome in the ledger and Omega memory; merge low-risk gated fixes.",
        arguments: { issueKey: "{{input.issueKey}}", keeperText: "{{nodes.keeper.content}}" },
        failOnError: false,
      }),
      outputStep("done", { inputFrom: "nodes.land.content" }),
    ],
  });
  return workflow.workflow;
}

export interface IssueRunResult {
  readonly issueKey: string;
  readonly status: string;
  readonly resumed: boolean;
  readonly steps: readonly { readonly nodeId: string; readonly status: string }[];
  readonly output: unknown;
}

export interface IssueRunOptions {
  readonly ctx: CrewContext;
  readonly agents: AgentSpecs;
  readonly input: IssueShiftInput;
  readonly logger?: Logger;
}

/**
 * Run — or resume — the checkpointed issue workflow.
 *
 * If a checkpoint from an earlier process exists (the plug was pulled mid-shift),
 * the run resumes from it: finished steps are not executed again, and the Omega
 * tool journal answers any tool call that had already succeeded.
 */
export async function runIssueWorkflow(options: IssueRunOptions): Promise<IssueRunResult> {
  const { ctx, agents, input } = options;
  const logger = options.logger ?? ctx.logger;
  const { runsDir } = ctx.config;
  const issueKey = input.issueKey;
  const workflow = buildIssueWorkflow(agents);
  const tools = createIssueTools(ctx);
  const providers = ctx.config.model === "echo" ? undefined : [createProviderFromModel(ctx.config.model)];
  const app = createOmega({ tools: Object.values(tools), ...(providers ? { providers } : {}) });
  const runId = `owlshift-${safeKey(issueKey)}`;
  const journal = new FileOmegaDurableTaskJournalStore(journalPath(runsDir, issueKey));

  const saved = loadCheckpoint(runsDir, issueKey);
  const resumable = saved?.checkpoint && saved.checkpoint.phase !== "finished" ? saved.checkpoint : undefined;

  let currentSuperstep = resumable?.superstep ?? -1;
  const runner = new AgentWorkflowRunner({
    runtime: app.runtime,
    journal: { store: journal, runId },
    onEvent: (event: AgentWorkflowStreamEvent) => {
      if (event.path && event.path.length > 0) return;
      if (event.kind === "workflow.step.finished" && event.step) {
        currentSuperstep = Math.max(currentSuperstep, event.step.superstep);
        logger.line("step", `✓ ${event.step.nodeId}`, { issue: issueKey, superstep: event.step.superstep });
      } else if (event.kind === "workflow.step.failed" && event.step) {
        logger.line("step", `✗ ${event.step.nodeId}`, { issue: issueKey, superstep: event.step.superstep, error: event.error ?? "" });
      } else if (event.kind === "workflow.checkpointed" && event.checkpoint) {
        saveCheckpoint(runsDir, issueKey, event.checkpoint);
      } else if (event.kind === "workflow.failed") {
        logger.line("step", "workflow failed", { issue: issueKey, error: event.error ?? "" });
      }
    },
  });

  let run: Awaited<ReturnType<AgentWorkflowRunner["run"]>>;
  if (resumable) {
    logger.line("resume", `checkpoint found: continuing from step ${resumable.nextNodeIds.join(",") || "(end)"}`, {
      issue: issueKey,
      superstep: resumable.superstep,
      completed: resumable.completedNodeIds.join(","),
      next: resumable.nextNodeIds.join(","),
    });
    run = await runner.resume(workflow, { input: { ...input } }, { checkpoint: resumable, runId });
  } else {
    logger.line("start", `issue shift starting`, { issue: issueKey, rule: input.rule, type: input.type, severity: input.severity });
    run = await runner.run(workflow, { input: { ...input } });
  }

  return {
    issueKey,
    status: run.status,
    resumed: Boolean(resumable),
    steps: run.steps.map((step) => ({ nodeId: step.nodeId, status: step.status })),
    output: run.output,
  };
}
