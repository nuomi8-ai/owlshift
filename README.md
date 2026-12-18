# 🌙 Owlshift — the SonarQube tech-debt night crew

**Pick a boring developer chore. Wake up to checked code.**

Owlshift is a small team of AI agents that works the night shift on a real chore:
it reads open **SonarQube** issues, hands each one to **Tirion** (Sonar's coding
agent) to fix in its own git worktree, runs the tests, opens a pull request, and
**nothing merges until the SonarQube Cloud quality gate is green**. Every step is
checkpointed by **Omega** (Future AGI's agent framework), so if the process dies
at 3 AM — or you pull the plug — it carries on from the last finished step
without repeating work. In the morning you get a report.

Built for the **Night Shift hackathon** (WeMakeDevs × Sonar × Future AGI):
built with Tirion, runs on Omega.

---

## What happens during a shift

```text
runs/night-shift.log (real format)
[02:14] [triage]    triage 12 open issues, 9 not yet attempted
[02:14] [triage]    queued AYq9Rk1loose-eq (low risk, score 37) | source=scout-agent
[02:14] [start]     issue shift starting | issue=AYq9Rk1loose-eq rule=javascript:S1440
[02:14] [prepare]   created worktree | issue=AYq9Rk1loose-eq branch=owlshift/AYq9Rk1loose-eq
[02:15] [step]      ✓ brief | superstep=2
[02:15] [fix]       handing issue to Tirion | issue=AYq9Rk1loose-eq
[02:19] [fix]       Tirion finished | outcome=completed files=1 vortex=ready
[02:19] [verify]    tests passed | exit=0 dur=4.1s
[02:20] [pr]        opened pull request #12 | issue=AYq9Rk1loose-eq
[02:22] [gate]      poll 3: quality gate is OK
[02:22] [gate]      sonarqube quality gate: PASSED
[02:22] [land]      outcome recorded: merged (merged)
[03:12] [shift]     received SIGKILL — process gone
[03:13] [recover]   found an unfinished work order after a crash: AYq9Rk2unused-var
[03:13] [resume]    checkpoint found: continuing from step gate | superstep=5 next=gate
[03:14] [gate]      sonarqube quality gate: PASSED
[03:14] [land]      outcome recorded: merged (merged)
[05:47] [gate]      sonarqube quality gate (main): PASSED
[06:30] [report]    morning report written → runs/morning-report-2026-12-19.md
```

The morning report lists every issue, what happened to it, the quality gate
status, **what needs you** (pull requests waiting for approval) and **honest
notes** about what failed or was skipped.

## The crew

| Role | What it is | What it does |
| --- | --- | --- |
| **Scout** | Omega agent (`owlshift-scout`) | Triages open SonarQube issues, ranks the safe ones, writes the fix brief for Tirion. Falls back to a deterministic rule-based ranking if the model is unavailable. |
| **Fixer** | **Tirion** in headless mode | Receives Scout's brief and the exact SonarQube finding, edits the issue's git worktree, runs the tests, replies with a summary. Vortex (SonarQube checks inside Tirion's loop) is used when the project has it. |
| **Keeper** | Omega agent (`owlshift-keeper`) | Reads the evidence (Tirion's summary, diff size, tests, quality gate, Vortex analysis) and decides: merge without a human, or leave the pull request for the morning. |
| **Scribe** | Omega agent (`owlshift-scribe`) | Writes the morning report's narrative from the night's facts; a template is used if the model is unavailable. |

Each issue is one **Omega workflow** (`defineWorkflow`) with nine checkpointed
steps, one per superstep:

```text
issue → prepare → brief → fix → verify → open_pr → gate → keeper → land → done
         │         │      │      │       │         │      │      │
       worktree  Scout  Tirion tests   pull PR  SonarQube Keeper record
       + branch  agent  CLI            (reuse)  gate poll  agent  ledger
```

## How the two tools work together

- **Tirion builds and fixes the code.** Owlshift calls Tirion's documented
  headless surface: `tirion --prompt - --format result-json --result-file … --cd <worktree>`.
  In real runs Tirion's Vortex integration (`TIRION_VORTEX_TOKEN`,
  `TIRION_VORTEX_ORGANIZATION`, `TIRION_VORTEX_PROJECT`) analyses every change
  against SonarQube before Tirion finishes; the `vortex` block of Tirion's result
  JSON is recorded in the pull request and in the issue's artifacts. Tirion also
  sees this repository's `AGENTS.md`, so it knows how to build and test.
- **Omega keeps the work going.** `AgentWorkflowRunner` + `defineWorkflow`
  checkpoint every superstep (`onEvent` → `workflow.checkpointed` → atomic write
  of `runs/state/issues/<key>/checkpoint.json`), and a file-backed Omega
  **tool journal** (`FileOmegaDurableTaskJournalStore`) answers already-succeeded
  tool calls after a restart. `resume()` continues at the first unfinished step.
  Omega Memory (`FileMemoryStore`) keeps one record per outcome so the crew
  remembers what it tried.
- **SonarQube is the gate.** The `gate` step polls
  `GET /api/qualitygates/project_status?projectKey=…&pullRequest=…` until the
  module's quality gate is `OK` or `ERROR`. Only `OK` can reach the merge call,
  and only for low-risk issues (`CODE_SMELL`, MAJOR/MINOR/INFO). Everything else
  stays an open pull request that the morning report asks you to approve.

## Quick start

Requirements: Node.js **22.18+** (runs TypeScript directly), git, a SonarQube
Cloud account with the project imported, and — for real shifts — the Tirion CLI
(`curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh`)
with a model provider configured.

```bash
npm install
cp .env.example .env      # fill SONAR_TOKEN, GITHUB_TOKEN, model key, repo
node src/main.ts doctor   # checks node, git, tirion, SonarQube gate API, token, model
node src/main.ts night    # work a 6.5-hour shift (a round every 20 minutes)
node src/main.ts resume   # resume after a crash / pulled plug (one pass, no new triage)
node src/main.ts report   # re-write the morning report from the ledger
npm test                  # 57 keyless tests: crash recovery, gate, workflow, CLI…
```

### Try it locally with no keys: the pull-the-plug demo

```bash
npm run plug-pull
```

This copies `demo-target/` (a tiny invoice ledger with deliberate code smells)
into a throwaway git repo, starts a fake SonarQube Cloud API and uses
`scripts/fake-tirion.mjs` (same CLI surface as Tirion). It runs the real
`src/main.ts night`, **SIGKILLs it while the gate step is polling**, restarts it
with `resume`, and prints the evidence: the checkpoint at superstep 5, the
resume line `continuing from step gate`, one Tirion invocation in total, and the
merged outcome + morning report.

## Pull-the-plug test (real run)

1. Start the night: `node src/main.ts night` (systemd, tmux, or a hosted runner).
2. While it is working an issue (`[fix] handing issue to Tirion` or
   `[gate] poll …`), kill it hard: `kill -9 <pid>` or close the terminal.
3. Start it again: `node src/main.ts night` (or `node src/main.ts resume`).
4. The log shows `[recover] found an unfinished work order after a crash` and
   `[resume] checkpoint found: continuing from step <step>`. Finished steps
   (`prepare`, `brief`, `fix`, `verify`, `open_pr`) are not run again; the tool
   journal guarantees it for tool calls that had already succeeded.
5. Commit `runs/` (the log, ledger and morning report) as the run evidence.

## Configuration

All settings come from the environment (`.env.example` documents each one):

| Variable | Default | Meaning |
| --- | --- | --- |
| `SONAR_HOST_URL` | `https://sonarcloud.io` | SonarQube Cloud (or Server) base URL |
| `SONAR_ORGANIZATION` | GitHub owner | SonarQube Cloud organization key |
| `SONAR_PROJECT_KEY` | `<owner>_<repo>` | SonarQube project key |
| `SONAR_TOKEN` | — | Token with Browse on the project; used for issues + gates |
| `OWLSHIFT_REPO` | `nuomi8-ai/owlshift` | GitHub `owner/repo` that PRs are opened on |
| `GITHUB_TOKEN` | — | Fine-grained PAT: Contents R/W, Pull requests R/W |
| `OWLSHIFT_MODEL` | `google:gemini-3.5-flash-lite` | Omega model route for Scout / Keeper / Scribe (`echo` = offline rules) |
| `TIRION_CMD` | `tirion` | Tirion CLI executable |
| `OWLSHIFT_TEST_COMMAND` | `npm test --silent` | Test command run in the issue worktree |
| `OWLSHIFT_AUTO_MERGE` | `low-risk` | `low-risk` (CODE_SMELL MAJOR/MINOR/INFO only), `never`, `always` |
| `OWLSHIFT_DURATION_HOURS` | `6.5` | Shift length |
| `OWLSHIFT_ROUND_MINUTES` | `20` | Minutes between rounds |
| `OWLSHIFT_MAX_ISSUES_PER_ROUND` / `_PER_NIGHT` | `2` / `6` | Work budget |
| `OWLSHIFT_DRY_RUN` | `false` | No push, no PR, no merge |
| `OWLSHIFT_ECHO` | `false` | Echo log lines to stdout |

`OWLSHIFT_FAKE_GITHUB_FILE` and `FAKE_TIRION_*` exist only for tests and the
offline demo.

## Repository layout

```text
src/
  main.ts       CLI: night | resume | report | doctor | help
  night.ts      NightRunner: recovery, rounds, triage, queue, heartbeat, report
  workflow.ts   the 9-step Omega workflow (defineWorkflow) + resume logic
  tools.ts      Omega tools: prepare_worktree, tirion_fix, verify_tests,
                open_pull_request, await_quality_gate, land_outcome
  agents.ts     Scout / Keeper / Scribe agents, prompts, JSON parsing, fallbacks
  tirion.ts     Tirion headless adapter + prompt builder + env allowlist
  sonar.ts      SonarQube Cloud Web API client (issues, quality gate)
  github.ts     pull-request client (REST + in-memory fake)
  gitops.ts     worktrees, diffs, commits, pushes
  state.ts      ledger, checkpoints, atomic writes
  logger.ts     timestamped night log + JSONL events
  report.ts     morning report
test/           57 tests (node:test, no API keys): crash/resume SIGKILL, gate
                paths, workflow, night rounds, CLI, GitHub/Sonar clients
scripts/        plug-pull-demo.mjs, fake-tirion.mjs, fake-sonar-fixture.json
demo-target/    a tiny sample app with deliberate SonarQube smells
runs/           night-shift.log · ledger.jsonl · checkpoints.jsonl ·
                morning-report-<date>.md   (state/ and artifacts/ are runtime)
sonar-project.properties   SonarQube Cloud project config (Sonar way gate, as-is)
.github/workflows/ci.yml   tests + coverage + SonarQube Cloud scan on every push/PR
AGENTS.md       instructions Tirion reads when it works in this repository
```

## How it was built

- Written with **Tirion**, Sonar's coding agent (see `AGENTS.md` for the
  conventions Tirion follows in this repo).
- Runs on **Omega** (`@future-agi/omega-core`, `@future-agi/omega-sdk`,
  `@future-agi/omega-memory` v1.5.0).
- Other tools used: none for the code itself; the deciding design and tests were
  reviewed with the repository's own CI (`npm test`, SonarQube Cloud).

## License

MIT — see [LICENSE](LICENSE).
