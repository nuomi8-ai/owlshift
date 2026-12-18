import json, os, time
HERE = os.path.dirname(os.path.abspath(__file__))
from e2b import Sandbox

sid = json.load(open(os.path.join(HERE, "sandbox.json")))["sandbox_id"]
sbx = Sandbox.connect(sid, timeout=3600)

r = sbx.commands.run(
    "cd /home/user && rm -rf owlshift && git clone --quiet https://github.com/nuomi8-ai/owlshift.git owlshift && cd owlshift && git log --oneline -3 && npm ci --no-audit --no-fund 2>&1 | tail -3 && ls -a | head -30",
    timeout=240, cwd="/home/user")
print(r.stdout); print("ERR", r.stderr[-1000:]); print("exit", r.exit_code)

env_lines = [
    f"SONAR_HOST_URL=https://sonarcloud.io",
    f"SONAR_ORGANIZATION=nuomi8-ai",
    f"SONAR_PROJECT_KEY=nuomi8-ai_owlshift",
    f"SONAR_TOKEN={os.environ['SONAR_TOKEN']}",
    f"OWLSHIFT_REPO=nuomi8-ai/owlshift",
    f"OWLSHIFT_BASE_BRANCH=main",
    f"GITHUB_TOKEN={os.environ['GITHUB_TOKEN_OWLSHIFT']}",
    f"OWLSHIFT_MODEL=google:gemini-3.5-flash-lite",
    f"GEMINI_API_KEY={os.environ['GEMINI_API_KEY']}",
    f"TIRION_CMD=tirion",
    f"TIRION_BUILD_PROVIDER_PROFILE=google",
    f"TIRION_BUILD_BASE_MODEL=gemini-3.1-flash-lite",
    f"OWLSHIFT_DURATION_HOURS=6.5",
    f"OWLSHIFT_ROUND_MINUTES=20",
    f"OWLSHIFT_MAX_ISSUES_PER_ROUND=2",
    f"OWLSHIFT_MAX_ISSUES_PER_NIGHT=6",
    f"OWLSHIFT_AUTO_MERGE=low-risk",
    f"OWLSHIFT_TEST_COMMAND=npm test --silent",
]
content = "\n".join(env_lines) + "\n"
sbx.files.write("/home/user/owlshift/.env", content)
r = sbx.commands.run("chmod 600 /home/user/owlshift/.env && ls -la /home/user/owlshift/.env && git -C /home/user/owlshift status --short | head", timeout=30)
print(r.stdout, r.stderr)

r = sbx.commands.run("cd /home/user/owlshift && node --env-file=.env src/main.ts doctor", timeout=120, cwd="/home/user/owlshift")
print("=== DOCTOR ===")
print(r.stdout); print(r.stderr[-500:]); print("exit", r.exit_code)
