import test from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import {
  Ledger,
  checkpointPath,
  clearCheckpoint,
  issueDir,
  loadCheckpoint,
  readJsonFile,
  readJsonl,
  safeKey,
  saveCheckpoint,
  writeJsonAtomic,
  appendJsonl,
} from "../src/state.ts";
import type { AgentWorkflowCheckpoint } from "@future-agi/omega-core";
import { tempDir } from "./helpers.ts";

const checkpoint: AgentWorkflowCheckpoint = {
  id: "cp-1",
  phase: "after_superstep",
  superstep: 2,
  createdAt: "2026-12-19T03:00:00.000Z",
  completedNodeIds: ["issue", "prepare", "brief"],
  scheduledNodeIds: ["fix"],
  matchedEdgeIds: [],
  nextNodeIds: ["fix"],
  state: { input: { issueKey: "AYx1" } },
};

test("safeKey turns SonarQube keys into filesystem-safe names", () => {
  assert.equal(safeKey("AYq9Rk1loose-eq"), "AYq9Rk1loose-eq");
  assert.equal(safeKey("org:project:file:12"), "org_project_file_12");
  assert.equal(safeKey("a".repeat(200)).length, 120);
});

test("writeJsonAtomic and readJsonFile round-trip and survive bad input", () => {
  const dir = tempDir();
  const file = join(dir, "nested", "data.json");
  writeJsonAtomic(file, { a: 1, b: ["x"] });
  assert.deepEqual(readJsonFile<{ a: number; b: string[] }>(file), { a: 1, b: ["x"] });
  assert.equal(readJsonFile(join(dir, "missing.json")), undefined);
});

test("Ledger tracks queued, pending and terminal states across reloads", () => {
  const dir = tempDir();
  const ledger = new Ledger(dir);
  assert.equal(ledger.file, join(dir, "state", "ledger.json"));
  ledger.upsert("AYx1", { status: "queued", attempts: 0, rule: "javascript:S1440", type: "CODE_SMELL", severity: "MAJOR" });
  ledger.upsert("AYx2", { status: "merged", attempts: 1 });
  ledger.upsert("AYx1", { status: "in_progress", attempts: 1 });
  assert.deepEqual(ledger.pending().map((state) => state.issueKey), ["AYx1"]);
  assert.equal(ledger.get("AYx2")?.status, "merged");
  assert.equal(ledger.has("AYx2"), true);
  assert.equal(ledger.has("nope"), false);

  const reloaded = new Ledger(dir);
  assert.equal(reloaded.get("AYx1")?.attempts, 1);
  assert.equal(reloaded.get("AYx1")?.rule, "javascript:S1440");
  assert.equal(reloaded.get("AYx1")?.createdAt, ledger.get("AYx1")?.createdAt);
  assert.equal(reloaded.get("AYx1")?.issueKey, "AYx1");
});

test("checkpoints are saved atomically to the issue directory and can be cleared", () => {
  const dir = tempDir();
  const saved = saveCheckpoint(dir, "AYx1", checkpoint);
  assert.equal(saved, checkpointPath(dir, "AYx1"));
  assert.equal(saved, join(issueDir(dir, "AYx1"), "checkpoint.json"));
  const loaded = loadCheckpoint(dir, "AYx1");
  assert.equal(loaded?.checkpoint.superstep, 2);
  assert.deepEqual(loaded?.checkpoint.nextNodeIds, ["fix"]);
  assert.equal(loadCheckpoint(dir, "missing"), undefined);

  const rows = readJsonl<{ issueKey: string; superstep: number }>(join(dir, "checkpoints.jsonl"));
  assert.equal(rows.length, 1);
  assert.equal(rows[0]?.superstep, 2);

  clearCheckpoint(dir, "AYx1");
  assert.equal(existsSync(checkpointPath(dir, "AYx1")), true);
  assert.equal(loadCheckpoint(dir, "AYx1"), undefined);
});

test("appendJsonl appends one JSON object per line", () => {
  const dir = tempDir();
  const file = join(dir, "out.jsonl");
  appendJsonl(file, { n: 1 });
  appendJsonl(file, { n: 2 });
  assert.deepEqual(readJsonl<{ n: number }>(file), [{ n: 1 }, { n: 2 }]);
});
