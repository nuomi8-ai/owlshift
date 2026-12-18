import test from "node:test";
import assert from "node:assert/strict";
import { FakeGitHubClient, GitHubApiError, RestGitHubClient, createGitHubClient } from "../src/github.ts";

interface Recorded {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

function stubFetch(handler: (request: Recorded) => { status: number; body: unknown }): { fetchImpl: typeof fetch; calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const request: Recorded = {
      url: String(input),
      method: init?.method ?? "GET",
      headers: (init?.headers ?? {}) as Record<string, string>,
      ...(typeof init?.body === "string" ? { body: init.body } : {}),
    };
    calls.push(request);
    const reply = handler(request);
    return new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("RestGitHubClient finds an open pull request by head branch and sends the token", async () => {
  const { fetchImpl, calls } = stubFetch((request) => {
    if (request.method === "GET" && request.url.includes("/pulls?state=open")) {
      return {
        status: 200,
        body: [
          { number: 9, html_url: "https://github.com/o/r/pull/9", state: "open", head: { ref: "other" }, base: { ref: "main" } },
          { number: 12, html_url: "https://github.com/o/r/pull/12", state: "open", merged: false, head: { ref: "owlshift/AY1" }, base: { ref: "main" } },
        ],
      };
    }
    return { status: 404, body: { message: "Not Found" } };
  });
  const client = new RestGitHubClient({ token: "ghp_test", fetchImpl });
  const found = await client.findOpenPullRequest({ owner: "o", repo: "r", head: "owlshift/AY1" });
  assert.equal(found?.number, 12);
  assert.equal(found?.url, "https://github.com/o/r/pull/12");
  assert.equal(found?.merged, false);
  assert.equal(calls[0]?.headers.Authorization, "Bearer ghp_test");
  assert.match(calls[0]?.url ?? "", /head=o%3Aowlshift%2FAY1/);

  const missing = await client.findOpenPullRequest({ owner: "o", repo: "r", head: "owlshift/none" });
  assert.equal(missing, null);
  // A 404 from GitHub reads as "nothing found", not an error.
  const notFoundClient = new RestGitHubClient({ token: "t", fetchImpl: stubFetch(() => ({ status: 404, body: {} })).fetchImpl });
  assert.equal(await notFoundClient.findOpenPullRequest({ owner: "o", repo: "r", head: "x" }), null);
});

test("RestGitHubClient creates a pull request with the right payload", async () => {
  const { fetchImpl, calls } = stubFetch(() => ({
    status: 201,
    body: { number: 5, html_url: "https://github.com/o/r/pull/5", state: "open", head: { ref: "owlshift/AY1" }, base: { ref: "main" } },
  }));
  const client = new RestGitHubClient({ token: "t", fetchImpl });
  const pr = await client.createPullRequest({ owner: "o", repo: "r", head: "owlshift/AY1", base: "main", title: "fix(sonar): x", body: "body" });
  assert.equal(pr.number, 5);
  assert.equal(calls[0]?.method, "POST");
  assert.equal(calls[0]?.url, "https://api.github.com/repos/o/r/pulls");
  assert.deepEqual(JSON.parse(calls[0]?.body ?? "{}"), { title: "fix(sonar): x", head: "owlshift/AY1", base: "main", body: "body" });
  assert.equal(calls[0]?.headers["X-GitHub-Api-Version"], "2022-11-28");
});

test("RestGitHubClient merges a pull request and raises GitHubApiError on failure", async () => {
  const okFetch = stubFetch(() => ({ status: 200, body: { merged: true, message: "Pull Request successfully merged" } }));
  const okClient = new RestGitHubClient({ token: "t", fetchImpl: okFetch.fetchImpl });
  const merged = await okClient.mergePullRequest({ owner: "o", repo: "r", number: 5 });
  assert.equal(merged.merged, true);
  assert.equal(okFetch.calls[0]?.method, "PUT");
  assert.deepEqual(JSON.parse(okFetch.calls[0]?.body ?? "{}"), { merge_method: "squash" });

  const badFetch = stubFetch(() => ({ status: 405, body: { message: "Pull Request is not mergeable" } }));
  const badClient = new RestGitHubClient({ token: "t", fetchImpl: badFetch.fetchImpl });
  await assert.rejects(() => badClient.mergePullRequest({ owner: "o", repo: "r", number: 5 }), (error: unknown) => error instanceof GitHubApiError && error.status === 405);

  const emptyFetch = stubFetch(() => ({ status: 200, body: "" }));
  const emptyClient = new RestGitHubClient({ token: "t", fetchImpl: emptyFetch.fetchImpl });
  await assert.rejects(
    () => emptyClient.createPullRequest({ owner: "o", repo: "r", head: "h", base: "main", title: "t", body: "b" }),
    (error: unknown) => error instanceof GitHubApiError && /no pull request/.test(error.message),
  );
});

test("FakeGitHubClient is idempotent per head branch and merges in place", async () => {
  const github = new FakeGitHubClient(7);
  const first = await github.createPullRequest({ owner: "o", repo: "r", head: "owlshift/AY1", base: "main", title: "a", body: "b" });
  const second = await github.createPullRequest({ owner: "o", repo: "r", head: "owlshift/AY1", base: "main", title: "a", body: "b" });
  assert.equal(first.number, 7);
  assert.equal(second.number, 7);
  assert.equal(github.pullRequests.length, 1);
  const merged = await github.mergePullRequest({ owner: "o", repo: "r", number: 7 });
  assert.equal(merged.merged, true);
  assert.equal(github.pullRequests[0]?.state, "closed");
  assert.equal(await github.findOpenPullRequest({ owner: "o", repo: "r", head: "owlshift/AY1" }), null);
  const missing = await github.mergePullRequest({ owner: "o", repo: "r", number: 99 });
  assert.equal(missing.merged, false);
});

test("createGitHubClient picks the fake or REST client from the mode", async () => {
  const fake = createGitHubClient({ mode: "fake", token: "" });
  assert.ok(fake instanceof FakeGitHubClient);
  const live = createGitHubClient({ mode: "live", token: "t", fetchImpl: stubFetch(() => ({ status: 404, body: {} })).fetchImpl });
  assert.ok(live instanceof RestGitHubClient);
});
