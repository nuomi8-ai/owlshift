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

## Architecture at a glance

```text
                         src/main.ts  (CLI: night · resume · report · doctor · help)
                                              │
                                              ▼
                                 NightRunner  (src/night.ts)
             rounds every 20 min · crash-recovery scan · triage · heartbeat · morning report
                    │                                     │                              │
         Scout  (Omega agent)              one Omega workflow per issue          Scribe  (Omega agent)
         triage + fix brief                (src/workflow.ts, 9 supersteps)       morning narrative
                    │                                     │
                    │   issue → prepare → brief → fix → verify → open_pr → gate → keeper → land → done
                    │             │       │       │      │       │        │       │       │
                    │        git worktree Scout  Tirion  npm test commit+  SonarQube Keeper  ledger +
                    │        + branch     agent   CLI    in wt    push     PR gate   agent   Omega memory
                    │                                     │        (reuse PR)
                    ▼                                     ▼
             Omega model provider                 Tirion CLI, headless (--prompt - --format result-json)
             (google:gemini-3.5-flash-lite)        + Vortex (SonarQube checks in the loop, when enabled)

             External APIs:  SonarQube Cloud Web API (issues, quality gate)  ·  GitHub REST (PR, merge)  ·  git (worktrees)
```

**State that survives a `SIGKILL` / pulled plug** (all under `runs/state/`, atomic writes):

| Layer | File | Written by | What it guarantees |
| --- | --- | --- | --- |
| Omega workflow checkpoint | `state/issues/<key>/checkpoint.json` | `AgentWorkflowRunner` `workflow.checkpointed` event, before the next superstep starts | `superstep`, `completedNodeIds`, `nextNodeIds` → `resume()` continues at the first unfinished step; finished nodes never run again |
| Omega tool journal | `state/issues/<key>/journal.jsonl` | `FileOmegaDurableTaskJournalStore` | already-succeeded tool calls replay from the journal (no repeated side effect); a call that was in flight when the process died is re-entered because every tool is `annotations: { idempotent: true }` and checks its own artifact file first |
| Night ledger | `state/ledger.json` + `ledger.jsonl` | `NightRunner` / `land_outcome` | which issues were touched (`queued / in_progress / merged / needs_review / failed / skipped`), attempts, PR number; `in_progress` is "interrupted by a crash" and gets resumed on the next start |
| Omega Memory | `state/memory.json` | `land_outcome` | one workspace record per outcome (AES-256-GCM, Omega `FileMemoryStore`) |

**Merge policy:** only `OK` gates reach the merge call, and by default
(`OWLSHIFT_AUTO_MERGE=low-risk`) only `CODE_SMELL` issues with
`MAJOR/MINOR/INFO` severity are auto-merged (squash). `BUG`, `VULNERABILITY`,
`BLOCKER`, `CRITICAL`, a Keeper `reject`, or a red/timed-out gate leave the PR
open, mark the issue `needs_review` and list it under **Needs you** in the morning report.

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
node --env-file=.env src/main.ts doctor   # checks node, git, tirion, SonarQube gate API, token, model
node --env-file=.env src/main.ts night    # work a 6.5-hour shift (a round every 20 minutes)
node --env-file=.env src/main.ts resume   # resume after a crash / pulled plug (one pass, no new triage)
node --env-file=.env src/main.ts report   # re-write the morning report from the ledger
npm test                                  # 66 keyless tests: crash recovery, gate, workflow, CLI, report, config…
```

> **`--env-file=.env` matters.** Owlshift does not load `.env` itself (no dotenv
> dependency); Node 22's `node --env-file=.env` does it. Without the flag every
> value falls back to its default and `doctor` will report missing tokens.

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

## Crash-recovery proof

Besides the keyless SIGKILL test (`test/crash.test.ts`) and the offline demo
above, the pull-the-plug drill was run on the **real stack** (real SonarQube
Cloud project, real Tirion 0.5.0.983, real GitHub PR) on **2026-12-18
10:58–11:00 UTC** in the E2B sandbox:

```text
[10:58:24Z] [triage] queued AaKIwI7l9O4JGqD7X0lw (low risk, score 90) | source=scout-agent
[10:58:26Z] [fix] handing issue to Tirion | issue=AaKIwI7l9O4JGqD7X0lw
[10:58:59Z] [fix] Tirion finished | outcome=completed files=2 dur=33s
[10:59:17Z] [verify] tests passed | exit=0 dur=17.6s
[10:59:19Z] [pr] opened pull request #1 | pr=1 url=https://github.com/nuomi8-ai/owlshift/pull/1
[10:59:19Z] [gate] poll 1: quality gate is UNKNOWN | pr=1
   ← kill -9 2772 right here (checkpoint superstep=5, next=gate, completed=issue,prepare,brief,fix,verify,open_pr)
[10:59:31Z] [recover] found an unfinished work order after a crash: AaKIwI7l9O4JGqD7X0lw | superstep=5 … next=gate
[10:59:31Z] [resume] checkpoint found: continuing from step gate | superstep=5 … next=gate
[10:59:31Z] [gate] poll 1: quality gate is UNKNOWN | pr=1
[11:00:16Z] [gate] poll 5: quality gate is NONE | pr=1
[11:00:47Z] [gate] poll 8: quality gate is OK | pr=1
[11:00:47Z] [gate] sonarqube quality gate: PASSED | pr=1 polls=8
[11:00:49Z] [land] outcome recorded: needs_review | pr=1 gate=OK
```

- No finished work was repeated: `grep -c 'handing issue to Tirion'` = **1**,
  `running tests` = **1**, `opened pull request` = **1**; the ledger kept
  `attempts=1` and the issue ended `needs_review` (BUG/MAJOR is never
  auto-merged — the gate was green and PR #1 waited for a human; it was reviewed
  and merged as `9b7baa63`, with both CI checks and the SonarQube PR gate `OK`).
- `tirion-result.json` shows the real Tirion run: outcome `completed`, 2 files
  changed (`src/state.ts`, `test/state.test.ts`), 10 model steps, 33 s.
- `node --env-file=.env src/main.ts doctor` reported **11/11 ✓** in the sandbox
  (node, git, repository, tirion, sonar gate OK, github, model, runs dir, log
  file, events file, ledger).
- The raw smoke-drill files (log, checkpoint, ledger, gate/verify/fix results,
  `tirion-result.json`, `fix.patch`, morning report) are archived in
  [`e2b/results/`](e2b/results) next to the sandbox scripts; the 6.5-hour
  night-shift log, events, ledger, checkpoints and morning report are committed
  in [`runs/`](runs).

## The 6.5-hour night shift — 2026-12-18 → 2026-12-19

A real, unattended shift ran on an E2B sandbox with the real Tirion CLI, the
real SonarQube Cloud project and real GitHub pull requests:

| | |
| --- | --- |
| Host | E2B sandbox `owlshift-node22` — 2 vCPU / 4 GiB, Node 22.24.0, Tirion 0.5.0.983, Omega 1.5.0 |
| Models | Omega agents `google:gemini-3.5-flash-lite` · Tirion `gemini-3.1-flash-lite` |
| Shift | **2026-12-18 20:17:06 → 2026-12-19 02:52:29 CST** (12:17:06Z → 18:52:29Z) — 6 h 35 min, one process (pid 6324) |
| Rounds · heartbeats · crashes recovered | **16 · 16 · 0** |
| Evidence | [`runs/night-shift.log`](runs/night-shift.log) (106 timestamped lines) · [`runs/events.jsonl`](runs/events.jsonl) · [`runs/checkpoints.jsonl`](runs/checkpoints.jsonl) · [`runs/ledger.jsonl`](runs/ledger.jsonl) · [`runs/morning-report-2026-12-18.md`](runs/morning-report-2026-12-18.md) · [`runs/night-stdout.log`](runs/night-stdout.log) |

What happened in round 1:

1. `[triage]` Scout read the open SonarQube issues (1 open, 1 fresh) and queued
   `AaKIwI7l9O4JGqD7X0ly` — `typescript:S1534`, BUG / MAJOR, `src/state.ts:196`,
   "Duplicate name 'updatedAt'." (low risk, score 90, `source=scout-agent`).
2. `[fix]` Tirion finished in **24 s** (1 file changed); `[verify]` the tests
   passed in **17.5 s**.
3. `[pr]` opened **PR #2** — <https://github.com/nuomi8-ai/owlshift/pull/2>
   (head `102eee9ad7c6`).
4. `[gate]` the SonarQube quality gate for PR #2 turned `OK` on poll 9, about
   80 s after the PR was opened.
5. `[land]` Keeper recorded **`needs_review`**: BUG / MAJOR is not in the
   low-risk auto-merge class, so the gate-green PR waited for a human.
6. Rounds 2–16 triaged the remaining open issues (there were none left to pick),
   checked the `main` quality gate (`PASSED`, 5 conditions) and wrote one
   timestamped heartbeat each.

The PR was reviewed and **squash-merged as `0198dbbc`** on 2026-12-19
10:41:30Z. On `main` right after the merge:

- GitHub Actions [`ci` run 50477509967](https://github.com/nuomi8-ai/owlshift/actions/runs/50477509967): **success**
- `npm run test:coverage`: **66 / 66 tests pass**, **97.60 %** line coverage
- SonarQube Cloud: **quality gate PASSED** (5 conditions: new
  reliability / security / maintainability rating A, 0.0 % new duplicated
  lines, 100 % hotspots reviewed), **0 open issues**, 91.7 % coverage on `main` —
  <https://sonarcloud.io/dashboard?id=nuomi8-ai_owlshift&branch=main>

Honest notes:

- **E2B Hobby caps a sandbox at 1 hour of continuous runtime.** The sandbox was
  created with `lifecycle.on_timeout="pause"` and an external `keepalive.py`
  resumed it (`Sandbox.connect`), so the same process carried on. Paused
  stretches show up as longer gaps between rounds (about 50 minutes between
  rounds 9→10, 12→13 and 15→16); the wall-clock shift is still one 6 h 35 min
  run in one log file.
- **Vortex was not enabled** on the free SonarQube Cloud organisation, so
  `tirion-result.json` has no `vortex` block; Owlshift's own `gate` step enforced
  the quality gate and Keeper never merges without `OK`.
- After PR #1 was merged (before the long shift) only **one** SonarQube issue
  was left open, so the crew fixed that one; the rest of the night is honest
  heartbeat + gate-check log, not filler.
- Both PRs (#1 from the pull-the-plug drill, #2 from the 6.5-hour shift) were
  merged by the maintainer after review: #1 as `9b7baa63`, #2 as `0198dbbc`.

## Running the 6.5-hour shift unattended on E2B

The crew is meant to run overnight on a small always-on Linux box. Our
reference host is an **E2B sandbox** (`owlshift-node22` template: 2 vCPU / 4 GiB /
12 GB disk, Node 22.24.0) with the **Tirion CLI** installed inside it. Scripts
are in [`e2b/`](e2b/README.md).

### 1 · Build the template and create the sandbox

```bash
export E2B_API_KEY=…            # https://e2b.dev → API keys
python3 e2b/build_template.py   # Template().from_base_image() + Node 22.24.0, fixed 2 vCPU / 4096 MB
python3 e2b/create_sandbox.py   # Sandbox.create(template="owlshift-node22", timeout=3600,
                                #   lifecycle=SandboxLifecycle(on_timeout="pause")) → e2b/sandbox.json
```

### 2 · Install Tirion inside the sandbox (once)

```bash
curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o /tmp/tirion-install.sh
sh /tmp/tirion-install.sh --no-app     # ~15 s, GPG-signature verified → ~/.local/bin/tirion (0.5.0.983)
printf '%s\n' "$GEMINI_API_KEY" | tirion auth set google    # stored credential (headless-friendly)
```

Tirion needs a **provider profile and a model** together (a model flag alone
fails with `no provider is configured`):

```dotenv
TIRION_BUILD_PROVIDER_PROFILE=google
TIRION_BUILD_BASE_MODEL=gemini-3.1-flash-lite
```

Tirion's `google` provider reads `GOOGLE_API_KEY` / `TIRION_GOOGLE_KEY`, **not**
`GEMINI_API_KEY` — storing the credential with `tirion auth set google` is the
simplest headless setup. (Vortex is optional: if the SonarQube Cloud org does
not have it enabled, `tirion-result.json` simply has no `vortex` block and
Owlshift's own quality-gate step still guards the merge.)

### 3 · Prepare the repo and environment

```bash
python3 e2b/setup_repo.py   # git clone → npm ci → writes /home/user/owlshift/.env (chmod 600) → doctor
```

`.env` in the sandbox holds `SONAR_TOKEN`, `GITHUB_TOKEN` (the
`nuomi8-ai/owlshift` token), `GEMINI_API_KEY`, the `TIRION_BUILD_*` pair and the
`OWLSHIFT_*` schedule settings. `doctor` must print **11/11 checks ok**.

### 4 · Start the night shift

```bash
cd /home/user/owlshift
nohup node --env-file=.env src/main.ts night > runs/night-stdout.log 2>&1 &
```

Defaults: **6.5 h** (`OWLSHIFT_DURATION_HOURS`), a round every 20 min, ≤2 issues
per round, ≤6 issues per night, low-risk auto-merge, one heartbeat line per round
so the log spans the whole night even if no issue is left to fix.

### 5 · Keep the sandbox awake (E2B Hobby 1-hour cap)

E2B Hobby limits a sandbox to **1 hour of continuous runtime** (`set_timeout`
is clamped to `started_at + 3600 s`). The sandbox is created with
`lifecycle.on_timeout="pause"`, which freezes it with memory + filesystem intact
and costs nothing while paused. An external scheduler calls `keepalive.py` every
20–30 min: `Sandbox.connect(id, timeout=3600)` resumes the paused sandbox in
~0.35 s, resets the 1-hour window, and prints the running process + last log
line. Paused time still counts toward Owlshift's wall-clock deadline, so 6.5 h
leaves a 30-minute margin over the 6-hour requirement. Running cost is about
**$0.1656/h** (2 vCPU + 4 GiB), i.e. ≈ $1.08 for a 6.5-hour night.

### 6 · After the night

```bash
cd /home/user/owlshift
git add runs/night-shift.log runs/events.jsonl runs/ledger.jsonl runs/checkpoints.jsonl runs/morning-report-*.md
git commit -m "runs: night shift 2026-12-19" && git push
```

`runs/state/` and `runs/artifacts/` stay out of git (`.gitignore`), so the
committed evidence is only the timestamped log, ledger and morning report.

## Pull-the-plug test (real run)

1. Start the night: `node --env-file=.env src/main.ts night` (systemd, tmux, or a hosted runner).
2. While it is working an issue (`[fix] handing issue to Tirion` or
   `[gate] poll …`), kill it hard: `kill -9 <pid>` or close the terminal.
3. Start it again: `node --env-file=.env src/main.ts night` (or `node --env-file=.env src/main.ts resume`).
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
| `TIRION_BUILD_PROVIDER_PROFILE` / `TIRION_BUILD_BASE_MODEL` | — | Provider profile + model passed to Tirion (both are required) |
| `TIRION_VORTEX_*` | — | Optional Vortex connection (`CLOUD`, `ORGANIZATION`, `PROJECT`, `TOKEN`) |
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
test/           66 tests (node:test, no API keys): crash/resume SIGKILL, gate
                paths, workflow, night rounds, CLI, report, config, clients
scripts/        plug-pull-demo.mjs, fake-tirion.mjs, fake-sonar-fixture.json
demo-target/    a tiny sample app with deliberate SonarQube smells
e2b/            E2B sandbox scripts for the unattended 6.5 h run + Tirion setup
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
