/** SonarQube Cloud Web API client — the crew's source of truth for issues and the quality gate. */

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly type: string;
  readonly severity: string;
  readonly component: string;
  readonly project: string;
  readonly line?: number;
  readonly message: string;
  readonly status?: string;
  readonly creationDate?: string;
  readonly tags?: readonly string[];
  readonly effort?: string;
}

export interface SonarGateCondition {
  readonly metricKey: string;
  readonly status: string;
  readonly comparator?: string;
  readonly errorThreshold?: string;
  readonly actualValue?: string;
  readonly periodIndex?: number;
}

export interface SonarGateResult {
  /** `OK`, `ERROR`, `WARN` or `NONE` (no analysis yet). */
  readonly status: string;
  readonly passed: boolean;
  readonly conditions: readonly SonarGateCondition[];
  readonly ignoredConditions?: boolean;
}

export class SonarApiError extends Error {
  readonly status: number;
  readonly body: string;

  constructor(status: number, body: string, message: string) {
    super(message);
    this.name = "SonarApiError";
    this.status = status;
    this.body = body;
  }
}

export interface SonarClientOptions {
  readonly hostUrl: string;
  readonly token: string;
  readonly organization?: string;
  readonly fetchImpl?: typeof fetch;
  readonly timeoutMs?: number;
}

interface RawIssue {
  key: string;
  rule: string;
  type: string;
  severity: string;
  component: string;
  project: string;
  line?: number;
  message: string;
  status?: string;
  creationDate?: string;
  tags?: string[];
  debt?: string;
  effort?: string;
}

interface RawIssueSearchResponse {
  total?: number;
  paging?: { pageIndex?: number; pageSize?: number; total?: number };
  issues?: RawIssue[];
}

export interface ListIssuesParams {
  readonly projectKey: string;
  readonly resolved?: boolean;
  readonly types?: readonly string[];
  readonly severities?: readonly string[];
  readonly pageSize?: number;
  readonly maxPages?: number;
}

export interface RawGateResponse {
  projectStatus?: {
    status?: string;
    ignoredConditions?: boolean;
    conditions?: SonarGateCondition[];
  };
}

/** Normalise a project_status response into a small result the crew can act on. */
export function parseGateResponse(raw: RawGateResponse): SonarGateResult {
  const status = raw.projectStatus?.status ?? "NONE";
  return {
    status,
    passed: status === "OK",
    conditions: raw.projectStatus?.conditions ?? [],
    ...(raw.projectStatus?.ignoredConditions !== undefined ? { ignoredConditions: raw.projectStatus.ignoredConditions } : {}),
  };
}

/** One-line human summary of a gate result, e.g. `ERROR (new_coverage: 42.0 < 80)`. */
export function describeGate(result: SonarGateResult): string {
  if (result.passed) return `OK (${result.conditions.length} conditions)`;
  const failing = result.conditions.filter((condition) => condition.status !== "OK");
  const details = failing
    .map((condition) => {
      const comparator = condition.comparator ?? "";
      const threshold = condition.errorThreshold ?? "";
      return `${condition.metricKey}: ${condition.actualValue ?? "?"} ${comparator} ${threshold}`.trim();
    })
    .join("; ");
  return details.length > 0 ? `${result.status} (${details})` : result.status;
}

function toSonarIssue(raw: RawIssue): SonarIssue {
  return {
    key: raw.key,
    rule: raw.rule,
    type: raw.type,
    severity: raw.severity,
    component: raw.component,
    project: raw.project,
    ...(typeof raw.line === "number" ? { line: raw.line } : {}),
    message: raw.message,
    ...(raw.status ? { status: raw.status } : {}),
    ...(raw.creationDate ? { creationDate: raw.creationDate } : {}),
    ...(raw.tags ? { tags: raw.tags } : {}),
    ...(raw.debt ?? raw.effort ? { effort: raw.debt ?? raw.effort } : {}),
  };
}

export class SonarClient {
  readonly hostUrl: string;
  private readonly token: string;
  private readonly organization: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(options: SonarClientOptions) {
    this.hostUrl = options.hostUrl.replace(/\/$/, "");
    this.token = options.token;
    this.organization = options.organization;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.timeoutMs = options.timeoutMs ?? 30_000;
  }

  private async getJson<T>(path: string, params: Record<string, string | number | undefined>): Promise<T> {
    const url = new URL(`${this.hostUrl}${path}`);
    for (const [key, value] of Object.entries(params)) {
      if (value === undefined) continue;
      url.searchParams.set(key, String(value));
    }
    const headers: Record<string, string> = { Accept: "application/json" };
    if (this.token) headers.Authorization = `Bearer ${this.token}`;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      const response = await this.fetchImpl(url, { headers, signal: controller.signal });
      const text = await response.text();
      if (!response.ok) {
        throw new SonarApiError(response.status, text.slice(0, 500), `SonarQube API ${path} returned HTTP ${response.status}`);
      }
      try {
        return JSON.parse(text) as T;
      } catch {
        throw new SonarApiError(response.status, text.slice(0, 500), `SonarQube API ${path} returned invalid JSON`);
      }
    } finally {
      clearTimeout(timer);
    }
  }

  /** Open issues of a project, newest analysis first, all pages up to `maxPages`. */
  async listIssues(params: ListIssuesParams): Promise<SonarIssue[]> {
    const pageSize = params.pageSize ?? 100;
    const maxPages = params.maxPages ?? 3;
    const issues: SonarIssue[] = [];
    for (let page = 1; page <= maxPages; page += 1) {
      const raw = await this.getJson<RawIssueSearchResponse>("/api/issues/search", {
        organization: this.organization,
        componentKeys: params.projectKey,
        resolved: params.resolved === false ? "false" : undefined,
        types: params.types?.join(","),
        severities: params.severities?.join(","),
        p: page,
        ps: pageSize,
      });
      const batch = (raw.issues ?? []).map(toSonarIssue);
      issues.push(...batch);
      const total = raw.paging?.total ?? raw.total ?? batch.length;
      if (issues.length >= total || batch.length < pageSize) break;
    }
    return issues;
  }

  /** Quality gate of a pull request (decorated by the SonarQube Cloud GitHub app / CI analysis). */
  async getPullRequestGate(params: { projectKey: string; pullRequest: number | string }): Promise<SonarGateResult> {
    const raw = await this.getJson<RawGateResponse>("/api/qualitygates/project_status", {
      projectKey: params.projectKey,
      pullRequest: params.pullRequest,
    });
    return parseGateResponse(raw);
  }

  /** Quality gate of a branch (default branch when `branch` is omitted). */
  async getBranchGate(params: { projectKey: string; branch?: string }): Promise<SonarGateResult> {
    const raw = await this.getJson<RawGateResponse>("/api/qualitygates/project_status", {
      projectKey: params.projectKey,
      branch: params.branch,
    });
    return parseGateResponse(raw);
  }

  /** Link to one issue in the SonarQube Cloud web UI (for PR bodies and the morning report). */
  issueUrl(projectKey: string, issueKey: string): string {
    return `${this.hostUrl}/project/issues?id=${encodeURIComponent(projectKey)}&issues=${encodeURIComponent(issueKey)}&open=${encodeURIComponent(issueKey)}`;
  }

  /** Link to the project's main branch on SonarQube Cloud. */
  projectUrl(projectKey: string): string {
    return `${this.hostUrl}/project/overview?id=${encodeURIComponent(projectKey)}`;
  }
}
