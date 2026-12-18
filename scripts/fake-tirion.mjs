#!/usr/bin/env node
// A stand-in for the Tirion CLI with the same headless surface Owlshift uses:
//   tirion --prompt - --format result-json --result-file <f> --cd <dir> ...
// It reads the prompt from stdin, applies the first matching fixture fix to the
// file named in the prompt, and writes Tirion's result JSON. Tests and the
// local plug-pull demo use it instead of the real 610 MB Tirion binary.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";

const argv = process.argv.slice(2);
function flag(name) {
  const index = argv.indexOf(name);
  return index >= 0 ? argv[index + 1] : undefined;
}

const cd = flag("--cd") ?? process.cwd();
const resultFile = flag("--result-file");
const answerFile = flag("--output-last-message");
const mode = process.env.FAKE_TIRION_MODE ?? "ok";
const sleepMs = Number(process.env.FAKE_TIRION_SLEEP_MS ?? "0");

const prompt = await new Promise((resolve) => {
  let data = "";
  process.stdin.setEncoding("utf8");
  process.stdin.on("data", (chunk) => { data += chunk; });
  process.stdin.on("end", () => resolve(data));
});

function writeResult(payload, text) {
  if (resultFile) {
    mkdirSync(dirname(resultFile), { recursive: true });
    writeFileSync(resultFile, JSON.stringify(payload, null, 2), "utf8");
  }
  if (answerFile) {
    mkdirSync(dirname(answerFile), { recursive: true });
    writeFileSync(answerFile, text, "utf8");
  }
  process.stdout.write(`${text}\n`);
}

if (mode === "sleep") {
  await new Promise((resolve) => setTimeout(resolve, sleepMs > 0 ? sleepMs : 600_000));
}

if (mode === "fail") {
  const payload = { outcome: { status: "failed", reason: "fake tirion was told to fail" }, final_text: "" };
  writeResult(payload, "");
  process.stderr.write("error: fake tirion failed on purpose\n");
  process.exit(1);
}

const fixFile = process.env.FAKE_TIRION_FIXES;
let fixes = [];
if (fixFile && existsSync(fixFile)) {
  fixes = JSON.parse(readFileSync(fixFile, "utf8")).fixes ?? [];
}
const location = /- Location: (.+?)(?:, line (\d+))?\s*$/m.exec(prompt);
const componentFromPrompt = location ? location[1].trim() : undefined;

let applied = null;
if (mode !== "noop") {
  for (const fix of fixes) {
    if (fix.match && !prompt.includes(fix.match)) continue;
    const file = join(cd, fix.file ?? componentFromPrompt ?? "");
    if (!existsSync(file)) continue;
    const before = readFileSync(file, "utf8");
    if (!before.includes(fix.search)) continue;
    writeFileSync(file, before.replace(fix.search, fix.replace), "utf8");
    applied = { file: fix.file ?? componentFromPrompt, rule: fix.rule };
    break;
  }
}

const summary = applied
  ? `Fixed ${applied.rule ?? "the SonarQube finding"} in ${applied.file}: ${applied.note ?? "applied the minimal change and kept behaviour identical"}.`
  : "Looked at the issue and left the code unchanged.";
const payload = {
  version: "0.5.0.983-fake",
  final_text: summary,
  outcome: { status: "completed" },
  usage: { session: { input_tokens: 1200, output_tokens: 180 } },
  vortex: {
    phase: "ready",
    analysis: { scope: "task_changes", trigger: "completion", issues: 0, findings: 0, change_status: applied ? "clean" : "not_run", analyzed_file_count: applied ? 1 : 0 },
  },
};
writeResult(payload, summary);
process.exit(0);
