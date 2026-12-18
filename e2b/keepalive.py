"""Keep the Owlshift E2B sandbox alive across the Hobby 1-hour continuous-runtime cap.

The sandbox was created with lifecycle.on_timeout = "pause" (full memory + filesystem
snapshot). E2B Hobby lets a sandbox run at most 1 hour at a stretch; pausing and
resuming resets that window. Calling `Sandbox.connect(id, timeout)` on a paused
sandbox resumes it (processes continue where they froze) and sets a fresh expiry
of now + timeout seconds.

Run this from an external scheduler (e.g. a Pickle scheduled action) every
20-30 minutes while the 6.5h night shift is running. Needs E2B_API_KEY in the
environment (vault named secret, injected when the command reads it by name).

Usage: python3 keepalive.py [sandbox_id] [timeout_seconds]
"""
import json
import os
import sys

from e2b import Sandbox

HERE = os.path.dirname(os.path.abspath(__file__))


def main() -> int:
    state = json.load(open(os.path.join(HERE, "sandbox.json")))
    sid = sys.argv[1] if len(sys.argv) > 1 else state["sandbox_id"]
    timeout = int(sys.argv[2]) if len(sys.argv) > 2 else 3600

    before = Sandbox.get_info(sid)
    sbx = Sandbox.connect(sid, timeout=timeout)
    after = Sandbox.get_info(sid)
    print(f"sandbox {sid}: state {before.state} -> {after.state}, end_at {after.end_at}")

    r = sbx.commands.run(
        "pgrep -fa 'src/main.ts (night|resume)' | head -2; "
        "tail -n 1 /home/user/owlshift/runs/night-shift.log 2>/dev/null; "
        "date -u +%FT%TZ",
        timeout=20,
        cwd="/home/user/owlshift",
    )
    print(r.stdout.strip())
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
