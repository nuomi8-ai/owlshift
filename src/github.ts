/** GitHub pull-request client (REST) with an in-memory fake for tests and local demos. */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PullRequestRef {
  readonly number: number;
  readonly url: string;
  readonly head: string;
  readonly base: string;
  readonly state: string;
  readonly merged?: boolean;
}

export interface CreatePullRequestInput {
  readonly owner: string;
  readonly repo: string;
  readonly head: string;
  readonly base: string;
  readonly title: string;
  readonly body: string;
}

export interface GitHubClient {
  /** An open pull request whose head branch is `head`, if one exists (crash-safe idempotency). */
  findOpenPullRequest(input: { owner: string; repo: string; head: string }): Promise<PullRequestRef | null>;
  createPullRequest(input: CreatePullRequestInput): Promise<PullRequestRef>;
  mergePullRequest(input: { owner: string; repo: string; number: number; method?: "merge" | "squash" | "rebase" }): Promise<{ merged: boolean; message: string }>;
}

export class GitHubApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string, message: string) {
    super(message);
    this.name = "GitHubApiError";
    this.status = status;
    this.body = body;
  }
}

interface RestPull {
  number: number;
  html_url: string;
  state: string;
  merged?: boolean;
  head: { ref: string };
  base: { ref: string };
}

function toRef(pull: RestPull): PullRequestRef {
  return {
    number: pull.number,
    url: pull.html_url,
    head: pull.head?.ref ?? "",
    base: pull.base?.ref ?? "",
    state: pull.state,
    ...(pull.merged !== undefined ? { merged: pull.merged } : {}),
  };
}

export class RestGitHubClient implements GitHubClient {
  private readonly token: string;
  private readonly apiBase: string;
  private readonly fetchImpl: typeof fetch;

  constructor(options: { token: string; apiBase?: string; fetchImpl?: typeof fetch }) {
    this.token = options.token;
    this.apiBase = (options.apiBase ?? "https://api.github.com").replace(/\/$/, "");
    this.fetchImpl = options.fetchImpl ?? fetch;
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T | null> {
    const response = await this.fetchImpl(`${this.apiBase}${path}`, {
      method,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: `Bearer ${this.token}`,
        "X-GitHub-Api-Version": "2022-11-28",
        ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    if (response.status === 404) return null;
    if (!response.ok) {
      throw new GitHubApiError(response.status, text.slice(0, 500), `GitHub API ${method} ${path} returned HTTP ${response.status}`);
    }
    return text ? (JSON.parse(text) as T) : (null as T);
  }

  async findOpenPullRequest(input: { owner: string; repo: string; head: string }): Promise<PullRequestRef | null> {
    const path = `/repos/${input.owner}/${input.repo}/pulls?state=open&head=${encodeURIComponent(`${input.owner}:${input.head}`)}`;
    const pulls = await this.request<RestPull[]>("GET", path);
    const match = pulls?.find((pull) => pull.head?.ref === input.head);
    return match ? toRef(match) : null;
  }

  async createPullRequest(input: CreatePullRequestInput): Promise<PullRequestRef> {
    const pull = await this.request<RestPull>("POST", `/repos/${input.owner}/${input.repo}/pulls`, {
      title: input.title,
      head: input.head,
      base: input.base,
      body: input.body,
    });
    if (!pull) throw new GitHubApiError(400, "", "GitHub API returned no pull request");
    return toRef(pull);
  }

  async mergePullRequest(input: { owner: string; repo: string; number: number; method?: "merge" | "squash" | "rebase" }): Promise<{ merged: boolean; message: string }> {
    interface MergeResponse { merged?: boolean; message?: string }
    const result = await this.request<MergeResponse>("PUT", `/repos/${input.owner}/${input.repo}/pulls/${input.number}/merge`, {
      merge_method: input.method ?? "squash",
    });
    return { merged: result?.merged === true, message: result?.message ?? (result?.merged ? "Merged" : "Not merged") };
  }
}

/** In-memory GitHub used by tests and the local plug-pull demo (optionally persisted to a JSON file). */
export class FakeGitHubClient implements GitHubClient {
  readonly pullRequests: PullRequestRef[] = [];
  private nextNumber: number;
  private readonly file?: string;

  constructor(start = 1, file?: string) {
    this.nextNumber = start;
    this.file = file;
    if (file) this.load();
  }

  private load(): void {
    if (!this.file || !existsSync(this.file)) return;
    try {
      const data = JSON.parse(readFileSync(this.file, "utf8")) as { nextNumber?: number; pulls?: PullRequestRef[] };
      this.pullRequests.push(...(data.pulls ?? []));
      if (typeof data.nextNumber === "number") this.nextNumber = data.nextNumber;
    } catch {
      // A corrupt fake store is treated as empty.
    }
  }

  private save(): void {
    if (!this.file) return;
    mkdirSync(dirname(this.file), { recursive: true });
    writeFileSync(this.file, JSON.stringify({ nextNumber: this.nextNumber, pulls: this.pullRequests }, null, 2), "utf8");
  }

  async findOpenPullRequest(input: { owner: string; repo: string; head: string }): Promise<PullRequestRef | null> {
    return this.pullRequests.find((pull) => pull.head === input.head && pull.state === "open") ?? null;
  }

  async createPullRequest(input: CreatePullRequestInput): Promise<PullRequestRef> {
    const existing = await this.findOpenPullRequest({ owner: input.owner, repo: input.repo, head: input.head });
    if (existing) return existing;
    const number = this.nextNumber;
    this.nextNumber += 1;
    const ref: PullRequestRef = {
      number,
      url: `https://github.com/${input.owner}/${input.repo}/pull/${number}`,
      head: input.head,
      base: input.base,
      state: "open",
    };
    this.pullRequests.push(ref);
    this.save();
    return ref;
  }

  async mergePullRequest(input: { owner: string; repo: string; number: number }): Promise<{ merged: boolean; message: string }> {
    const index = this.pullRequests.findIndex((pull) => pull.number === input.number);
    if (index < 0) return { merged: false, message: `Pull request #${input.number} not found` };
    const pull = this.pullRequests[index];
    this.pullRequests[index] = { ...pull, state: "closed", merged: true };
    this.save();
    return { merged: true, message: "Pull request successfully merged" };
  }
}

export function createGitHubClient(options: { mode: "live" | "fake"; token: string; apiBase?: string; fetchImpl?: typeof fetch; fakeFile?: string }): GitHubClient {
  if (options.mode === "fake") return new FakeGitHubClient(1, options.fakeFile);
  return new RestGitHubClient({ token: options.token, ...(options.apiBase ? { apiBase: options.apiBase } : {}), ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}) });
}
