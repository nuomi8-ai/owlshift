# e2b/ — the sandbox that runs Owlshift's 6.5-hour night shift

Reference setup for running the night crew unattended on an [E2B](https://e2b.dev)
sandbox with the **Tirion CLI** installed inside it. Everything here was verified
against the real E2B service and the real Tirion binary on 2026-12-18.

## What the sandbox is

| Item | Value |
| --- | --- |
| Template | `owlshift-node22` — built from the base image with Node 22.24.0, fixed **2 vCPU / 4 GiB RAM / 12 GB disk** |
| Tirion | `0.5.0.983` in `~/.local/bin/tirion` (installed with `install.sh --no-app`, GPG signature verified) |
| Model | `tirion auth set google` credential + `TIRION_BUILD_PROVIDER_PROFILE=google` + `TIRION_BUILD_BASE_MODEL=gemini-3.1-flash-lite` |
| Repo | `/home/user/owlshift` clone of `nuomi8-ai/owlshift`, `npm ci` done, `.env` (chmod 600) |
| Limits measured | Hobby max **1 h** continuous runtime (`set_timeout` is clamped to `started_at + 3600 s`); pause → `Sandbox.connect(id, timeout=3600)` resumes in ~0.35 s and resets the window; paused sandboxes cost nothing and keep memory + processes |
| Cost | 2 vCPU + 4 GiB = **$0.1656/h** → 6.5 h ≈ $1.08 of the Hobby $100 credit |
| Inside limits | `ulimit -f` and `-t` unlimited (the 610 MiB `tirion` binary installs fine), passwordless sudo |

## Scripts

| Script | What it does |
| --- | --- |
| `build_template.py` | Builds the `owlshift-node22` template (base image + Node 22.24.0 in `$HOME`, 2 vCPU / 4096 MB) |
| `create_sandbox.py` | `Sandbox.create(template="owlshift-node22", timeout=3600, lifecycle=SandboxLifecycle(on_timeout="pause"))` → writes `sandbox.json` |
| `setup_repo.py` | Clones `nuomi8-ai/owlshift`, runs `npm ci`, writes `.env` from the environment (`SONAR_TOKEN`, `GITHUB_TOKEN` = the owlshift token, `GEMINI_API_KEY`, `TIRION_BUILD_*`, `OWLSHIFT_*`), runs `doctor` (expects 11/11 ✓) |
| `tirion_auth.py` | Pipes `GEMINI_API_KEY` into `tirion auth set google` through stdin (Tirion's google provider does not read `GEMINI_API_KEY` directly) |
| `keepalive.py` | For the 6.5 h run: call from an external scheduler every 20–30 min. Resumes an auto-paused sandbox / extends the 1-hour window, prints the running process + last log line |

## Order of operations

```bash
export E2B_API_KEY=…   # https://e2b.dev → API keys

python3 e2b/build_template.py            # once: build the template
python3 e2b/create_sandbox.py            # create sandbox.json (lifecycle.on_timeout=pause)

# inside the sandbox (via E2B SDK commands):
#   curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh -o /tmp/tirion-install.sh
#   sh /tmp/tirion-install.sh --no-app

python3 e2b/tirion_auth.py               # store the Gemini key in Tirion's credential store
python3 e2b/setup_repo.py                # clone, npm ci, .env, doctor → 11/11 ✓

# start the night shift (inside the sandbox):
#   cd /home/user/owlshift
#   nohup node --env-file=.env src/main.ts night > runs/night-stdout.log 2>&1 &

# from outside, every 20–30 min until the shift ends:
python3 e2b/keepalive.py
```

Notes:

- Owlshift does not load `.env` itself — always `node --env-file=.env …`.
- If E2B is lost mid-night, `runs/state/` (checkpoints, journal, ledger) is the
  complete recovery state: copy it to a new sandbox and run
  `node --env-file=.env src/main.ts resume`.
- After the shift, commit `runs/night-shift.log`, `runs/morning-report-*.md`,
  `runs/events.jsonl`, `runs/ledger.jsonl`, `runs/checkpoints.jsonl` to the repo
  (`runs/state/` and `runs/artifacts/` are git-ignored).
