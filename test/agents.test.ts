import test from "node:test";
import assert from "node:assert/strict";
import {
  createAgentSpecs,
  defaultBrief,
  defaultVerdict,
  deterministicScoutPlan,
  extractJson,
  parseKeeperVerdict,
  parseScribeReport,
  parseScoutPlan,
  riskOf,
  scoutPrompt,
  type KeeperEvidence,
  type ScoutCandidate,
} from "../src/agents.ts";

const candidates: ScoutCandidate[] = [
  { issueKey: "AY3", rule: "javascript:S1440", type: "CODE_SMELL", severity: "MAJOR", component: "src/a.js", line: 4, message: "Use ===" },
  { issueKey: "AY1", rule: "javascript:S2068", type: "VULNERABILITY", severity: "BLOCKER", component: "src/b.js", line: 9, message: "Hard-coded credential" },
  { issueKey: "AY2", rule: "javascript:S1481", type: "CODE_SMELL", severity: "MINOR", component: "src/c.js", message: "Unused variable" },
  { issueKey: "AY4", rule: "javascript:S3512", type: "BUG", severity: "CRITICAL", component: "src/d.js", line: 1, message: "Prefer template literal" },
];

test("deterministicScoutPlan ranks code smells first, skips tried keys, and honours the limit", () => {
  const picks = deterministicScoutPlan(candidates, { alreadyTried: ["AY3"], limit: 2 });
  assert.equal(picks.length, 2);
  assert.deepEqual(picks.map((pick) => pick.issueKey), ["AY2", "AY4"]);
  assert.equal(picks[0]?.risk, "low");
  assert.equal(picks[1]?.risk, "medium");
  assert.ok(picks[0]!.score > picks[1]!.score);
  assert.match(picks[0]!.brief, /src\/c\.js/);
});

test("riskOf classifies issue types and severities", () => {
  assert.equal(riskOf({ type: "CODE_SMELL", severity: "MAJOR" }), "low");
  assert.equal(riskOf({ type: "CODE_SMELL", severity: "BLOCKER" }), "medium");
  assert.equal(riskOf({ type: "BUG", severity: "MINOR" }), "medium");
  assert.equal(riskOf({ type: "VULNERABILITY", severity: "MINOR" }), "high");
});

test("defaultBrief mentions file and rule", () => {
  const brief = defaultBrief(candidates[0]!);
  assert.match(brief, /javascript:S1440/);
  assert.match(brief, /src\/a\.js line 4/);
});

test("extractJson tolerates code fences and surrounding chatter", () => {
  assert.deepEqual(extractJson('```json\n[{"a":1}]\n```'), [{ a: 1 }]);
  assert.deepEqual(extractJson('Here you go: {"verdict":"approve"} — done'), { verdict: "approve" });
  assert.equal(extractJson("no json here"), null);
});

test("parseScoutPlan accepts valid picks and falls back for unknown keys", () => {
  const reply = '```json\n[{"issueKey":"AY2","risk":"low","score":77,"reason":"tiny","brief":"Change the thing in src/c.js carefully and keep tests passing."},{"issueKey":"NOPE","risk":"low"}]\n```';
  const picks = parseScoutPlan(reply, candidates, 5);
  assert.equal(picks?.length, 1);
  assert.equal(picks?.[0]?.issueKey, "AY2");
  assert.equal(picks?.[0]?.score, 77);
  assert.equal(parseScoutPlan("Echo: {limit}", candidates, 5), null);
});

test("parseScoutPlan fills defaults for missing fields", () => {
  const picks = parseScoutPlan('[{"issueKey":"AY3"}]', candidates, 5);
  assert.equal(picks?.[0]?.risk, "low");
  assert.equal(picks?.[0]?.score, 50);
  assert.equal(picks?.[0]?.brief, defaultBrief(candidates[0]!));
});

test("scoutPrompt includes candidate JSON, memory hints and the limit", () => {
  const prompt = scoutPrompt(candidates, ["AY9: failed — tests broke"], 2);
  assert.match(prompt, /Limit: 2/);
  assert.match(prompt, /AY9: failed/);
  assert.match(prompt, /javascript:S1440/);
});

const evidence: KeeperEvidence = {
  issueKey: "AY3",
  rule: "javascript:S1440",
  type: "CODE_SMELL",
  severity: "MAJOR",
  message: "Use ===",
  fixOk: true,
  fixSummary: "replaced loose equality",
  filesChanged: 1,
  testsPassed: true,
  testSummary: "tests passed in 0.3s",
  gateStatus: "OK",
  gateSummary: "OK (1 conditions)",
  prUrl: "https://github.com/nuomi8-ai/owlshift/pull/3",
};

test("defaultVerdict maps evidence to approve / needs_human / reject", () => {
  assert.equal(defaultVerdict(evidence).verdict, "approve");
  assert.equal(defaultVerdict({ ...evidence, gateStatus: "ERROR" }).verdict, "needs_human");
  assert.equal(defaultVerdict({ ...evidence, testsPassed: false }).verdict, "needs_human");
  assert.equal(defaultVerdict({ ...evidence, fixOk: false }).verdict, "reject");
});

test("parseKeeperVerdict reads JSON and falls back on chatter", () => {
  const fallback = defaultVerdict(evidence);
  const parsed = parseKeeperVerdict('{"verdict":"needs_human","summary":"looks odd","reason":"maybe","morningBullets":["check this"]}', fallback);
  assert.equal(parsed.verdict, "needs_human");
  assert.equal(parsed.summary, "looks odd");
  assert.deepEqual(parsed.morningBullets, ["check this"]);
  assert.equal(parseKeeperVerdict("Echo: {...}", fallback).verdict, fallback.verdict);
});

test("parseScribeReport rejects echo replies and accepts real markdown", () => {
  assert.equal(parseScribeReport("Echo: anything"), null);
  assert.equal(parseScribeReport("too short"), null);
  assert.match(parseScribeReport("A calm night: the crew fixed two issues while you slept.") ?? "", /calm night/);
});

test("createAgentSpecs builds three tool-free agents on the given model", () => {
  const specs = createAgentSpecs("echo");
  assert.equal(specs.scout.id, "owlshift-scout");
  assert.equal(specs.keeper.id, "owlshift-keeper");
  assert.equal(specs.scribe.id, "owlshift-scribe");
  assert.deepEqual(specs.scout.tools, []);
  assert.equal(specs.scout.model, "echo");
});
