#!/usr/bin/env node
/** Owlshift CLI: night | resume | report | doctor | help. */
import { existsSync } from "node:fs";
import { loadConfig, eventsFile, logFile, type OwlshiftConfig } from "./config.ts";
import { runCommand, gitVersion, revParse } from "./gitops.ts";
import { NightRunner } from "./night.ts";
import { SonarClient, describeGate } from "./sonar.ts";
import { Ledger } from "./state.ts";

const HELP = `Owlshift — a night-shift crew of Omega agents that pays down SonarQube issues with Tirion.

Usage:
  node src/main.ts night     Work a full shift (default 6.5h, a round every 20 min)
  node src/main.ts resume    Resume work left by a crash or a pulled plug (one pass, no new triage)
  node src/main.ts report    Write the morning report from the ledger as it stands
  node src/main.ts doctor    Check configuration, tools and reachability
  node src/main.ts help      Show this help

Flags (override env):
  --hours <n>            Shift length in hours (OWLSHIFT_DURATION_HOURS)
  --round-minutes <n>    Minutes between rounds (OWLSHIFT_ROUND_MINUTES)
  --max-issues <n>       Issues per night (OWLSHIFT_MAX_ISSUES_PER_NIGHT)
  --per-round <n>        Issues picked per round (OWLSHIFT_MAX_ISSUES_PER_ROUND)
  --model <vendor:model> Model for Scout/Keeper/Scribe (OWLSHIFT_MODEL)
  --auto-merge <mode>    low-risk | never | always (OWLSHIFT_AUTO_MERGE)
  --dry-run              No push, no pull request, no merge
  --once                 Run a single round and stop
  --echo                 Echo log lines to stdout
`;

export function parseFlags(argv: readonly string[]): Partial<OwlshiftConfig> {
  const flags: Partial<OwlshiftConfig> = {};
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    const next = (): string => {
      const value = argv[i + 1];
      if (value === undefined) throw new Error(`Missing value for ${arg}`);
      i += 1;
      return value;
    };
    switch (arg) {
      case "--hours":
        flags.durationMs = Math.round(Number(next()) * 3_600_000);
        break;
      case "--round-minutes":
        flags.roundIntervalMs = Math.round(Number(next()) * 60_000);
        break;
      case "--max-issues":
        flags.maxIssuesPerNight = Number(next());
        break;
      case "--per-round":
        flags.maxIssuesPerRound = Number(next());
        break;
      case "--model":
        flags.model = next();
        break;
      case "--repo":
        next();
        break;
      case "--auto-merge": {
        const value = next();
        flags.autoMerge = value === "never" || value === "always" ? value : "low-risk";
        break;
      }
      case "--dry-run":
        flags.dryRun = true;
        break;
      case "--once":
        flags.once = true;
        break;
      case "--echo":
        flags.echo = true;
        break;
      default:
        if (arg?.startsWith("--")) throw new Error(`Unknown flag ${arg}`);
    }
  }
  return flags;
}

async function doctor(config: OwlshiftConfig): Promise<number> {
  const checks: { ok: boolean; label: string; detail: string }[] = [];
  const nodeMajor = Number(process.versions.node.split(".")[0]);
  const nodeMinor = Number(process.versions.node.split(".")[1]);
  checks.push({
    ok: nodeMajor > 22 || (nodeMajor === 22 && nodeMinor >= 18),
    label: "node",
    detail: `${process.versions.node} (needs >= 22.18)`,
  });

  try {
    const version = await gitVersion();
    checks.push({ ok: true, label: "git", detail: version });
  } catch {
    checks.push({ ok: false, label: "git", detail: "git not found" });
  }

  const insideRepo = await revParse(config.repoRoot, "HEAD");
  checks.push({ ok: Boolean(insideRepo), label: "repository", detail: insideRepo ? `${config.repoRoot} @ ${insideRepo.slice(0, 8)}` : `${config.repoRoot} is not a git repository` });

  const tirion = await runCommand(config.tirionCommand, ["--version"], { timeoutMs: 15_000 });
  checks.push({
    ok: tirion.code === 0,
    label: "tirion",
    detail: tirion.code === 0 ? tirion.stdout.trim().split("\n")[0] ?? "ok" : `\`${config.tirionCommand} --version\` failed: ${(tirion.stderr || "not found").trim().slice(0, 100)}`,
  });

  const sonar = new SonarClient({ hostUrl: config.sonarHostUrl, token: config.sonarToken, organization: config.sonarOrganization });
  if (!config.sonarToken) {
    checks.push({ ok: false, label: "sonar token", detail: "SONAR_TOKEN is not set (required for the quality gate API)" });
  } else {
    try {
      const gate = await sonar.getBranchGate({ projectKey: config.sonarProjectKey, branch: config.baseBranch });
      checks.push({ ok: true, label: "sonar gate", detail: `${describeGate(gate)}` });
    } catch (error) {
      checks.push({ ok: false, label: "sonar gate", detail: error instanceof Error ? error.message.slice(0, 160) : String(error) });
    }
  }
  checks.push({
    ok: config.githubMode === "fake" || Boolean(config.githubToken),
    label: "github",
    detail: config.githubMode === "fake" ? "fake client (tests/demo)" : config.githubToken ? `token set for ${config.owner}/${config.repo}` : "GITHUB_TOKEN is not set",
  });
  const providerKey = config.model.startsWith("google:") ? "GEMINI_API_KEY" : config.model.startsWith("groq:") ? "GROQ_API_KEY" : config.model.startsWith("openrouter:") ? "OPENROUTER_API_KEY" : "";
  checks.push({
    ok: config.model === "echo" || !providerKey || Boolean(process.env[providerKey]),
    label: "model",
    detail: `${config.model}${providerKey ? ` (${providerKey} ${process.env[providerKey] ? "set" : "not set"})` : ""}`,
  });
  checks.push({ ok: existsSync(config.runsDir), label: "runs dir", detail: config.runsDir });
  checks.push({ ok: true, label: "log file", detail: logFile(config) });
  checks.push({ ok: true, label: "events file", detail: eventsFile(config) });
  const ledger = new Ledger(config.runsDir);
  checks.push({ ok: true, label: "ledger", detail: `${ledger.all().length} issue(s) recorded, ${ledger.pending().length} pending` });

  let failures = 0;
  for (const check of checks) {
    if (!check.ok) failures += 1;
    process.stdout.write(`${check.ok ? "✓" : "⚠"} ${check.label.padEnd(12)} ${check.detail}\n`);
  }
  process.stdout.write(`\nOwlshift doctor: ${checks.length - failures}/${checks.length} checks ok\n`);
  return failures === 0 ? 0 : 1;
}

async function main(): Promise<number> {
  const command = process.argv[2] ?? "help";
  if (command === "help" || command === "--help" || command === "-h") {
    process.stdout.write(HELP);
    return 0;
  }
  const flags = parseFlags(process.argv.slice(3));
  let config = loadConfig(process.env, flags);

  if (command === "doctor") return doctor(config);

  if (command === "resume") {
    config = { ...config, once: true, scout: false };
  } else if (command === "report") {
    const runner = new NightRunner(config);
    const now = new Date();
    const gate = await runner.checkMainGate();
    const file = await runner.writeReport({ rounds: 0, heartbeats: 0, crashesRecovered: 0, startedAt: now, endedAt: now, mainGate: gate });
    process.stdout.write(`Morning report written to ${file}\n`);
    return 0;
  } else if (command !== "night") {
    process.stderr.write(`Unknown command "${command}". Run \`node src/main.ts help\`.\n`);
    return 2;
  }

  const runner = new NightRunner(config);
  const stop = (signal: NodeJS.Signals): void => {
    runner.logger.line("shift", `received ${signal} — stopping now (progress is checkpointed)`, { pid: process.pid });
    process.exit(signal === "SIGINT" ? 130 : 143);
  };
  process.once("SIGTERM", () => stop("SIGTERM"));
  process.once("SIGINT", () => stop("SIGINT"));

  const summary = await runner.start();
  process.stdout.write(
    `\nOwlshift shift done: ${summary.issues.filter((state) => state.status === "merged").length} merged, ` +
      `${summary.issues.filter((state) => state.status === "needs_review").length} need review, ` +
      `${summary.issues.filter((state) => state.status === "failed").length} failed ` +
      `(${summary.rounds} rounds, ${summary.heartbeats} heartbeats).\nMorning report: ${summary.reportFile}\n`,
  );
  return 0;
}

const isMain = process.argv[1] && import.meta.filename === (await import("node:path")).resolve(process.argv[1]);
if (isMain) {
  main().then(
    (code) => {
      process.exitCode = code;
    },
    (error: unknown) => {
      process.stderr.write(`${error instanceof Error ? error.stack ?? error.message : String(error)}\n`);
      process.exitCode = 1;
    },
  );
}
