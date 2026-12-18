# AGENTS.md — conventions for coding agents (Tirion) in Owlshift

Owlshift is a Node.js 22.18+ TypeScript project that runs **without a build
step** (Node strips types natively). Keep it that way.

## Commands

| Task | Command |
| --- | --- |
| Run all tests | `npm test` |
| Tests + lcov coverage | `npm run test:coverage` (writes `coverage/lcov.info`) |
| CLI help | `node src/main.ts help` |
| Environment check | `node src/main.ts doctor` |
| Offline pull-the-plug demo | `npm run plug-pull` |

Do not add a bundler, a transpiler, or a test framework other than `node:test`.
Dependencies are limited to `@future-agi/omega-core`, `@future-agi/omega-sdk`
and `@future-agi/omega-memory`; never install anything from the `@omega` npm
scope.

## Code rules

- ESM only (`"type": "module"`). Import local files with their `.ts` extension
  (`import { x } from "./x.ts"`), and use `import type` for type-only imports.
- Only type-strippable TypeScript: no `enum`, no `namespace`, no constructor
  parameter properties (`constructor(private x: number)`) — Node's type
  stripping rejects them.
- Every tool in `src/tools.ts` must stay **idempotent after a crash**: check the
  issue's artifact file on disk (`fix-result.json`, `pr-result.json`,
  `gate-result.json`, …) before doing the side effect, and annotate the tool
  with `annotations: { idempotent: true }` so the Omega tool journal lets a
  resumed run re-enter a step that was in flight when the process died.
- Write state atomically (`writeJsonAtomic` / `writeTextAtomic` in `src/state.ts`).
  Never write secrets to `runs/` or any committed file.
- `src/tirion.ts` builds Tirion's environment from an allowlist. Never pass
  `GITHUB_TOKEN` or `SONAR_TOKEN` to the Tirion child process; Vortex receives
  the SonarQube token only through `TIRION_VORTEX_TOKEN`.
- Log through the `Logger` (`logger.line(tag, message, fields)`); the night log
  is the evidence of the unattended run, so log every meaningful step.
- Do not weaken the SonarQube quality gate, `sonar-project.properties` or the
  exclusions. Fix the code instead.
- Keep functions small and give every exported function a short doc comment —
  SonarQube's maintainability rules are part of this repo's quality gate.

## Where things are

- `src/night.ts` — rounds, recovery, triage, queue, heartbeat, morning report.
- `src/workflow.ts` — the nine-step Omega workflow (one superstep per step).
- `src/tools.ts` — the six Omega tools; the only place side effects happen.
- `src/agents.ts` — Scout / Keeper / Scribe prompts, JSON parsing and the
  deterministic fallbacks used when the model is offline (`OWLSHIFT_MODEL=echo`).
- `src/sonar.ts`, `src/github.ts`, `src/gitops.ts`, `src/tirion.ts` — external
  systems, each with a fake or stub path used by the keyless tests.
- `test/` — every behaviour above is covered by `node:test`; the pull-the-plug
  test in `test/crash.test.ts` SIGKILLs the real CLI mid-gate.

## When fixing a SonarQube issue here

1. Change only what the finding names; keep the public behaviour identical.
2. Add or adjust a test in `test/` for the changed behaviour.
3. Run `npm test` and make sure it stays green.
4. Do not commit, push, or open pull requests — the night crew commits after
   tests pass and the gate decides whether it may merge.
