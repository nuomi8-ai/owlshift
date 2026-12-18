import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { FileMemoryStore } from "@future-agi/omega-core";
import { NightRunner } from "../src/night.ts";
import { Ledger } from "../src/state.ts";
import { crewConfig, makeTempRepo, readLog, startFakeSonar, tempDir } from "./helpers.ts";

test("one night round triages two issues, fixes both with Tirion, merges them after the gate and writes the morning report", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 1, pullRequestGate: "OK", mainGate: "OK" });
  try {
    const config = crewConfig(repo.dir, sonar.url, {
      OWLSHIFT_MAX_ISSUES_PER_ROUND: "2",
      OWLSHIFT_MAX_ISSUES_PER_NIGHT: "2",
      OWLSHIFT_ONCE: "true",
    });
    const runner = new NightRunner(config);
    const summary = await runner.start();

    assert.equal(summary.rounds, 1);
    assert.equal(summary.heartbeats, 1);
    assert.equal(summary.crashesRecovered, 0);
    assert.equal(summary.mainGate?.status, "OK");

    const ledger = new Ledger(config.runsDir);
    const issues = ledger.all();
    assert.equal(issues.length, 2);
    assert.deepEqual(issues.map((state) => state.issueKey).sort(), ["AYq9Rk1loose-eq", "AYq9Rk3var-loop"]);
    for (const state of issues) {
      assert.equal(state.status, "merged");
      assert.equal(state.attempts, 1);
      assert.equal(state.outcome?.gateStatus, "OK");
      assert.equal(state.outcome?.testsPassed, true);
      assert.ok(state.prNumber !== undefined);
    }

    // Round budget respected: the other two issues were not touched.
    assert.equal(ledger.has("AYq9Rk2unused-var"), false);
    assert.equal(ledger.has("AYq9Rk4template-literal"), false);

    const log = readLog(config.runsDir);
    assert.match(log, /\[shift\] Owlshift night shift starting/);
    assert.match(log, /\[triage\] triage 4 open issues, 4 not yet attempted/);
    assert.match(log, /\[triage\] queued AYq9Rk1loose-eq \(low risk, score 37\) \| issue=AYq9Rk1loose-eq rule=javascript:S1440 risk=low source=rule-fallback/);
    assert.match(log, /\[heartbeat\] round 1 done — crew alive \| pending=0 mainGate=OK/);
    assert.match(log, /\[gate\] sonarqube quality gate \(main\): PASSED/);
    assert.match(log, /\[report\] morning report written/);

    assert.equal(existsSync(summary.reportFile), true);
    const report = readFileSync(summary.reportFile, "utf8");
    assert.match(report, /# 🌙 Owlshift Morning Report/);
    assert.match(report, /2 went through Tirion, passed the tests and the SonarQube quality gate and were merged\./);
    assert.match(report, /Main branch: \*\*OK\*\*/);
    assert.match(report, /Nothing needs you this morning\./);
    assert.match(report, /\| \[AYq9Rk1loose-eq\]/);

    // `land_outcome` wrote an Omega Memory record (the file is encrypted at rest; recall it through the store).
    const memoryPath = join(config.runsDir, "state", "memory.json");
    assert.equal(existsSync(memoryPath), true);
    assert.match(readFileSync(memoryPath, "utf8"), /omegaMemoryEncrypted/);
    const store = new FileMemoryStore(memoryPath);
    const hits = await store.search({ text: "AYq9Rk1loose-eq", scopes: ["workspace"], workspaceId: config.sonarProjectKey, limit: 5 });
    assert.ok(hits.length >= 1);
    assert.match(hits[0]!.record.content, /AYq9Rk1loose-eq.*merged/);
  } finally {
    await sonar.close();
  }
});

test("a second night does not re-pick issues the ledger already knows", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0, pullRequestGate: "OK" });
  try {
    const first = crewConfig(repo.dir, sonar.url, {
      OWLSHIFT_MAX_ISSUES_PER_ROUND: "2",
      OWLSHIFT_MAX_ISSUES_PER_NIGHT: "2",
      OWLSHIFT_ONCE: "true",
    });
    await new NightRunner(first).start();

    const second = crewConfig(repo.dir, sonar.url, {
      OWLSHIFT_MAX_ISSUES_PER_ROUND: "2",
      OWLSHIFT_MAX_ISSUES_PER_NIGHT: "4",
      OWLSHIFT_ONCE: "true",
    });
    const summary = await new NightRunner(second).start();
    const ledger = new Ledger(second.runsDir);
    assert.equal(ledger.all().length, 4);
    for (const state of ledger.all()) assert.equal(state.status, "merged");
    assert.equal(summary.rounds, 1);
    assert.match(readLog(second.runsDir), /triage 4 open issues, 2 not yet attempted/);
  } finally {
    await sonar.close();
  }
});

test("rounds repeat on the configured interval until the shift deadline", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0 });
  try {
    let clock = Date.UTC(2026, 11, 19, 1, 0, 0);
    const sleeps: number[] = [];
    const config = crewConfig(
      repo.dir,
      sonar.url,
      { OWLSHIFT_SCOUT: "false", OWLSHIFT_ONCE: "false" },
      { durationMs: 3_500, roundIntervalMs: 1_000 },
    );
    const runner = new NightRunner(config, {
      now: () => new Date(clock),
      sleep: async (ms: number) => {
        sleeps.push(ms);
        clock += ms;
      },
    });
    const summary = await runner.start();
    assert.deepEqual(sleeps, [1_000, 1_000, 1_000, 500]);
    assert.equal(summary.rounds, 5);
    assert.equal(summary.heartbeats, 5);
    const log = readLog(config.runsDir);
    assert.match(log, /scouting disabled for this run/);
    assert.match(log, /\[sleep\] next round in 1\.0 s at 2026-12-19T01:00:01\.000Z/);
  } finally {
    await sonar.close();
  }
});

test("scouting survives a SonarQube outage and still reports", async () => {
  const repo = makeTempRepo();
  const config = crewConfig(repo.dir, "http://127.0.0.1:9", { OWLSHIFT_ONCE: "true" });
  const runner = new NightRunner(config, { now: () => new Date("2026-12-19T03:00:00Z") });
  const summary = await runner.start();
  assert.equal(summary.rounds, 1);
  assert.equal(summary.issues.length, 0);
  const log = readLog(config.runsDir);
  assert.match(log, /could not list SonarQube issues/);
  assert.equal(existsSync(summary.reportFile), true);
  assert.match(readFileSync(summary.reportFile, "utf8"), /A quiet night/);
});

test("empty runs directory works from a brand new repo", async () => {
  const repo = makeTempRepo();
  const sonar = await startFakeSonar({ pendingPolls: 0 });
  try {
    const config = crewConfig(repo.dir, sonar.url, { OWLSHIFT_MAX_ISSUES_PER_NIGHT: "1", OWLSHIFT_ONCE: "true" });
    assert.equal(existsSync(config.runsDir), false);
    await new NightRunner(config).start();
    assert.equal(existsSync(join(config.runsDir, "night-shift.log")), true);
    assert.equal(existsSync(join(config.runsDir, "state", "ledger.json")), true);
  } finally {
    await sonar.close();
  }
});

test("NightRunner keeps temp test dirs isolated", () => {
  assert.notEqual(tempDir(), tempDir());
});
