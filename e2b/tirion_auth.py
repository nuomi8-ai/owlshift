import json, os, time
HERE = os.path.dirname(os.path.abspath(__file__))
from e2b import Sandbox
sid = json.load(open(os.path.join(HERE, "sandbox.json")))["sandbox_id"]
sbx = Sandbox.connect(sid, timeout=3600)
r = sbx.commands.run("printf '%s\\n' \"$GEMINI_API_KEY\" | tirion auth set google", envs={"GEMINI_API_KEY": os.environ["GEMINI_API_KEY"]}, timeout=60, cwd="/home/user")
print("auth set exit", r.exit_code)
print(r.stdout[-1500:])
print("ERR", r.stderr[-500:])
r = sbx.commands.run("tirion auth status google 2>&1 | head -20; echo ---; ls -la ~/.tirion/auth 2>/dev/null | head", timeout=30)
print(r.stdout)
