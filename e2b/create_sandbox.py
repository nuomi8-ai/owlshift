"""Create the Owlshift E2B sandbox from the owlshift-node22 template.

Writes e2b/sandbox.json (sandbox id + template) for the other helper scripts.
The sandbox uses lifecycle.on_timeout = "pause": E2B Hobby limits continuous
runtime to 1 hour, and on timeout the sandbox is frozen (memory + filesystem)
for free instead of being killed. keepalive.py resumes it and resets the window.

Usage: python3 create_sandbox.py
Needs E2B_API_KEY in the environment.
"""
import json
import os
import time

from e2b import Sandbox, SandboxLifecycle

HERE = os.path.dirname(os.path.abspath(__file__))
STATE = os.path.join(HERE, "sandbox.json")


def main() -> int:
    t0 = time.time()
    sbx = Sandbox.create(
        template="owlshift-node22",
        timeout=3600,
        lifecycle=SandboxLifecycle(on_timeout="pause", auto_resume=False),
    )
    info = Sandbox.get_info(sbx.sandbox_id)
    state = {
        "sandbox_id": sbx.sandbox_id,
        "template": "owlshift-node22",
        "created_at_str": str(info.started_at),
        "timeout": 3600,
        "state": "running",
    }
    with open(STATE, "w") as fh:
        json.dump(state, fh, indent=1)
    print(f"new sandbox {sbx.sandbox_id} in {round(time.time() - t0, 1)} s")
    print(
        "cpu", info.cpu_count, "mem", info.memory_mb,
        "started", info.started_at, "end", info.end_at, "lifecycle", info.lifecycle,
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
