# runs/ — the night crew's evidence

Committed to the repository:

- `night-shift.log` — every step the agents took, timestamped (`[2026-12-19T02:14:05Z] [tag] message | k=v`)
- `events.jsonl` — the same events as structured JSON Lines
- `ledger.jsonl` — one line per finished issue (append-only)
- `checkpoints.jsonl` — one line per Omega workflow checkpoint
- `morning-report-<YYYY-MM-DD>.md` — the handover report

Runtime-only, ignored by git:

- `state/` — the ledger, per-issue workorders, checkpoints, journals, artifacts
- `artifacts/` — Tirion prompts/results, diffs, test output per issue

A shift of 6.5 hours writes one `night-shift.log` and one morning report; both
are the proof of the unattended run (see the hackathon rules: "Save the log in a
`runs/` folder in your repo").
