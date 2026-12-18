import test from "node:test";
import assert from "node:assert/strict";
import { describeGate, parseGateResponse, SonarApiError, SonarClient } from "../src/sonar.ts";
import { startFakeSonar } from "./helpers.ts";

test("parseGateResponse normalises the projectStatus block", () => {
  const ok = parseGateResponse({ projectStatus: { status: "OK", conditions: [{ metricKey: "new_coverage", status: "OK", actualValue: "92.0" }] } });
  assert.equal(ok.passed, true);
  assert.equal(ok.conditions.length, 1);
  const none = parseGateResponse({});
  assert.equal(none.status, "NONE");
  assert.equal(none.passed, false);
});

test("describeGate summarises pass and failing conditions", () => {
  assert.equal(describeGate({ status: "OK", passed: true, conditions: [{ metricKey: "a", status: "OK" }] }), "OK (1 conditions)");
  const failing = describeGate({
    status: "ERROR",
    passed: false,
    conditions: [
      { metricKey: "new_coverage", status: "ERROR", comparator: "LT", errorThreshold: "80", actualValue: "41.0" },
      { metricKey: "new_duplicated_lines_density", status: "OK" },
    ],
  });
  assert.equal(failing, "ERROR (new_coverage: 41.0 LT 80)");
});

test("SonarClient lists open issues with org, project and bearer token", async () => {
  const sonar = await startFakeSonar();
  try {
    const client = new SonarClient({ hostUrl: sonar.url, token: "tok", organization: "nuomi8-ai" });
    const issues = await client.listIssues({ projectKey: "nuomi8-ai_owlshift", resolved: false, pageSize: 100 });
    assert.equal(issues.length, 4);
    assert.equal(issues[0]?.rule, "javascript:S1440");
    assert.equal(issues[0]?.line, 4);
    const request = sonar.requests.find((entry) => entry.path === "/api/issues/search");
    assert.equal(request?.auth, "Bearer tok");
    assert.match(request?.search ?? "", /organization=nuomi8-ai/);
    assert.match(request?.search ?? "", /componentKeys=nuomi8-ai_owlshift/);
    assert.match(request?.search ?? "", /resolved=false/);
  } finally {
    await sonar.close();
  }
});

test("SonarClient waits through NONE polls and reads pull-request gates", async () => {
  const sonar = await startFakeSonar({ pendingPolls: 2, pullRequestGate: "OK", mainGate: "OK" });
  try {
    const client = new SonarClient({ hostUrl: sonar.url, token: "tok" });
    const first = await client.getPullRequestGate({ projectKey: "nuomi8-ai_owlshift", pullRequest: 7 });
    assert.equal(first.status, "NONE");
    assert.equal(first.passed, false);
    await client.getPullRequestGate({ projectKey: "nuomi8-ai_owlshift", pullRequest: 7 });
    const third = await client.getPullRequestGate({ projectKey: "nuomi8-ai_owlshift", pullRequest: 7 });
    assert.equal(third.passed, true);
    assert.equal(sonar.gatePolls.get("7"), 3);
    const main = await client.getBranchGate({ projectKey: "nuomi8-ai_owlshift", branch: "main" });
    assert.equal(main.passed, true);
  } finally {
    await sonar.close();
  }
});

test("SonarClient reports failing gates and HTTP errors cleanly", async () => {
  const sonar = await startFakeSonar({ pendingPolls: 0, pullRequestGate: "ERROR" });
  try {
    const client = new SonarClient({ hostUrl: sonar.url, token: "tok" });
    const failed = await client.getPullRequestGate({ projectKey: "nuomi8-ai_owlshift", pullRequest: 3 });
    assert.equal(failed.status, "ERROR");
    assert.equal(failed.passed, false);
    await assert.rejects(
      () => client.getPullRequestGate({ projectKey: "nuomi8-ai_owlshift", pullRequest: 3 }).then(async () => {
        const bad = new SonarClient({ hostUrl: sonar.url, token: "tok" });
        return (bad as unknown as { getJson: (p: string, q: Record<string, string>) => Promise<unknown> }).getJson("/api/nope", {});
      }),
      (error: unknown) => error instanceof SonarApiError && error.status === 404,
    );
  } finally {
    await sonar.close();
  }
});

test("SonarClient builds web UI links for issues and projects", () => {
  const client = new SonarClient({ hostUrl: "https://sonarcloud.io/", token: "" });
  assert.equal(client.hostUrl, "https://sonarcloud.io");
  assert.match(client.issueUrl("p", "AY1"), /id=p&issues=AY1/);
  assert.match(client.projectUrl("p"), /overview\?id=p/);
});
