# 🌙 Owlshift — Night Shift 黑客松设计方案与搭建状态

> 本文件是 `handoffs/🌙-搭-night-shift-黑客松环境与原型` 的交付物：调研结论 + 完整设计 + 本地原型验证结果 + 下一步外部操作清单。
> 编写时间：2026-12-18 17:50 CST（距截止 2026-12-24 02:29 CST 约 **5 天 8 小时**）。
> 本次**没有**创建/推送公开 GitHub 仓库、没有花钱、没有调用付费 API（仅用免费档 Gemini 做了一次 9.5 秒的冒烟测试）。
>
> **2026-12-18 18:50 CST 更新：§5.1–§5.2 已完成并验证**
> - 公开仓库：https://github.com/nuomi8-ai/owlshift （public，MIT，`main` = `79b66768`；`_research/`、`node_modules/`、`.env` 未入库）
> - SonarQube Cloud 项目：https://sonarcloud.io/project/overview?id=nuomi8-ai_owlshift （org `nuomi8-ai`，project key 即 `nuomi8-ai_owlshift`，与 `sonar-project.properties` 一致；Automatic Analysis 已关，改为 CI-based / GitHub Actions；SonarQubeCloud GitHub App 已装到该 repo）
> - 令牌已存 vault：`GITHUB_TOKEN_OWLSHIFT`（GitHub OAuth，scope `repo, workflow, read:org`，供 push / PR 自动化）、`SONAR_TOKEN`（SonarQube Cloud user token，30 天有效至 2027-01-16）；GitHub Actions secret `SONAR_TOKEN` 已写入该 repo
> - CI（run 50279102632，workflow_dispatch on `main`）✅ 成功：`npm ci` → `npm run test:coverage` → `SonarSource/sonarqube-scan-action@v9` → **Quality gate: OK / PASSED**；lcov 被正确解析，**覆盖率 90.7%**（2932/3064 行）；scanner 仅提示 2 条被排除路径未解析（`scripts/fake-tirion.mjs`、`test/helpers.ts`），不影响门

---

## 0. 结论先行（TL;DR）

1. **项目名：Owlshift** — 「SonarQube 技术债夜班班组」。Omega 智能体团队夜里读 SonarQube Cloud 未关闭 issue → 挑安全的 → **把每个 issue 交给 Tirion（headless）在独立 git worktree 里修** → 跑测试 → 开 PR → **轮询 SonarQube 质量门，门绿了才允许合并（且只自动合低风险 CODE_SMELL）** → 早上交给 Scribe 写晨报。
2. 本地原型在 `work/night-shift/` 已完成并可跑：**57 个无密钥测试全部通过**（`npm test`），`src/` 行覆盖率 **95.7%**（Node 内置 lcov）。有一个**真正 SIGKILL 的 pull-the-plug 测试**（`test/crash.test.ts`）和可交互演示脚本（`npm run plug-pull`）。
3. 最硬的外部门槛已经摸清：
   - **Tirion CLI 二进制在本 /workspace 里装不了**：解压后 640,391,872 字节（≈610 MiB），而本环境 `ulimit -f` 硬上限 512 MiB（无法提升，memfd 也被同一上限拦住）。SHA-256 已核对无误（`1f6485f5…529e`），安装只能在别的机器（E2B 沙箱 / InstaBox VM / 用户的电脑）做。
   - **Omega 在本环境完全可用**：已装 Node 22.24.0（`/workspace/.local/toolchains/node-22`）+ `@future-agi/omega-{core,sdk,memory}@1.5.0`；免费档 Gemini（`google:gemini-3.5-flash-lite` + `GEMINI_API_KEY`）跑通了 Scout/Keeper/Scribe 全链路。
   - **SonarQube Cloud**：免费、GitHub 登录；API（`/api/issues/search`、`/api/qualitygates/project_status`）已封装并有用假服务器测过；CI 用 `SonarSource/sonarqube-scan-action@v9`（2026-12-16 刚发布）+ `sonar.qualitygate.wait=true`，覆盖率用 Node 内置 lcov。
   - **6 小时无人值守运行**：本沙箱有 300 秒/进程 CPU 上限且不是常驻运行环境，**必须换宿主机**（推荐 E2B 沙箱，用已有 $100 额度；备选 InstaBox 免费 VM / Lightning AI / GitHub Actions 6h job 上限的兜底方案）。见 §5。
4. 主代理接下来要做的外部动作全部列在 **§5 待办**（建公开仓库 → SonarQube Cloud 导入 → 装 Tirion → 选宿主机跑一夜 → 录视频 → 填表提交）。

---

## 1. 赛题与规则核对（2026-12-18 复核官方页）

- 官方页：https://www.wemakedevs.org/hackathons/nightshift ，规则：`/nightshift/rules`。
- 时间：Hacking **2026-12-17 02:31 CST → 2026-12-24 02:29 CST**（Dec 23 23:59 IST）。代码、agents、SonarQube 项目必须**赛期内创建**（现在建正好）。
- 奖金：Best use of both tools **$1,500**；Best use of Tirion **$1,000**；Best use of Omega **$1,000**；另实物：Best Morning Report（AirPods 5）、Best social post（Keychron 键盘）、Star Omega 抽奖（Apple HomeView）。
- 硬性要求（规则 9 条）：
  1. 任何人可参加，单人/≤4 人队。
  2. **必须用 Tirion 构建项目，agents 跑在 Omega 上**。
  3. repo 必须 **public + 开源 license + README + 无 secrets**。
  4. **main 分支必须过赛事 SonarQube quality gate，且不得改弱 gate**。
  5. agents 赛期内**无人值守连续跑 ≥6 小时**，有带时间戳的日志（放 `runs/` 并提交进 repo）。
  6. **≤3 分钟视频**：展示 Tirion 建项目、agents 运行、pull-the-plug 测试。
  7. 提交时填**反馈表**（Tirion + Omega 的 what worked/broke/missing）。
  8. 不得用雇主代码/数据/secrets（用自己 repo / 开源 fork / sample app 可以）。
  9. **伪造日志、摆拍、回收旧项目 = 取消资格**（日志必须是真的）。
- 评分（100 分）：Tirion+SonarQube **25**；Omega **25**；两工具配合 **20**；真实团队是否愿意持续跑 **20**；视频 **10**。平分时「配合分」高者胜。
- 拿满「两工具配合 20 分」的描述（官方原文）：
  - Good：用 Tirion 建、在 Omega 上跑。
  - Better：Omega agents 还会读 SonarQube 结果（失败检查/issues）并据此行动。
  - **Best：Omega agents 把每次代码改动交给 Tirion，SonarQube 不过不合并**——正是 Owlshift 的设计。
- 官方小贴士：`tirion --prompt` 可以无界面调用，Omega cookbook 第 52 号配方（`52-supervise-cli-subagents`）就是「把 coding agent 当 worker 管」。
- 官方 starter prompt 也点名参考 `examples/cookbook/39-crash-safe-workflow` 和 `41-nightly-scheduled-agent`，并要求 `runs/` 时间戳日志。

---

## 2. 调研结果

### 2.1 Omega（Future AGI，`future-agi/omega`，Apache-2.0）

- 版本：npm 已发布 **1.5.0**（2026-12-17 发布）；引擎 `node >= 22.18.0`；**零外部依赖**（`@future-agi/omega-core` 只依赖 `omega-memory`）。安装：`npm i -g @future-agi/omega` 或项目内装三件套 `omega-core / omega-sdk / omega-memory`（我们选了后者，见 `package.json`）。
- 关键 API（本原型实际用到并测过）：
  - `defineWorkflow({ id, name, steps })` + `inputStep / toolStep / agentStep / outputStep` → workflow 图；`agentStep(..., { inline: true })` 把 **AgentSpec 内嵌**进图里（不加 `inline` 会报 `unknown agent`，因为 runner 的 `agents` 选项要的是 spec 不是 `agent()` 返回值）。
  - `AgentWorkflowRunner({ runtime, journal, onEvent })`：`run(workflow, { input })` / `resume(workflow, { input }, { checkpoint, runId })`；**每个 superstep 结束都会发 `workflow.checkpointed` 事件**（`event.checkpoint` 含 `superstep / completedNodeIds / nextNodeIds / phase / state`），`onEvent` 被 await，所以落盘后再跑下一步 → 可在下一步副作用前用 **tmp+rename 原子写**保存。
  - **工具日志（journal）**：`new FileOmegaDurableTaskJournalStore(path)` + `journal: { store, runId }`。**实测坑**：如果进程死在一个 tool 节点执行中途，重启后该 tool 的 `started` 记录会让 resume **直接失败**（`Durable tool step … is started; its external effect is indeterminate…`），**除非**工具定义里写了 `annotations: { idempotent: true }`（或 readOnly）；写上后 resume 会重新执行这个 in-flight 工具，而**已成功的工具调用会从 journal 直接回放（不重复执行）**。我们给 6 个工具都标了 `idempotent: true`（gate 还加了 `readOnly: true`），并且每个工具自身先检查磁盘 artifact 再动手。
  - `createOmega({ tools, providers })`：**workflow 里跑非 echo 模型时必须在 createOmega 里注册 provider**（`providers: [createProviderFromModel(model)]`），否则 agent 节点报 `No provider is registered for model '…'`（已在 1 次真实 Gemini 冒烟里踩到并修好）。
  - `runAgent(spec, prompt, { providers?, memory? })`：单次 agent 调用（Scout 每轮 triage、Scribe 写晨报用）；`agent()` 返回 `{spec, tools}`，`spec` 可直接传给 `runAgent`。**注意**：`run` 选项里传 `{ maxTurns: 2 }` 会让 `app.run(input, runOptions)` 把选项当 agentId 解析而报 `Unknown agent: <prompt>` —— 不要传 `run`。
  - **Omega Memory**：`FileMemoryStore(path)` `put({ scope: "workspace", workspaceId, content, tags, importance })`；`search({ text, scopes:["workspace"], workspaceId, limit })` → `[{record, score, …}]`。**文件是 AES-256-GCM 加密的**（`omegaMemoryEncrypted`，key 在 Omega home 的 `store.key` 或 `OMEGA_STORE_KEY`），不要指望 grep 明文。
  - `FileDurableRunStore` / `SqliteDurableRunStore` + `DurableRunController` / `DurableRunWorker` 也在（本次用 workflow checkpoint + journal 做每个 issue 的恢复，没用 durable run 队列——理由见 §3.3）。
- 其他：`omega` CLI（`omega chat --backend echo`、`omega init`、`omega serve` 等）在 npm 包里；文档在 `docs/public-docs/`（约 200 篇，含 `concepts/durability.md`、`orchestration/durable-runs.md`、`workflows-execution.md`）。
- **本地运行可行性**：✅ 完全可用（除 Node 需自装）。echo 模型离线跑全部测试；真实模型用免费档 Gemini 9.5 s 跑通一夜单 issue 全流程。

### 2.2 Tirion（Sonar 的 coding agent，免费 beta；`tirioncode/tirion`）

- 仓库只有 release 资产 + 安装脚本 + README（产品本身闭源）；最新 **v0.5.0.983（2026-12-16）**；文档 https://www.tirioncode.com/docs/ 与 `/reference/`。
- 能力：读代码、改代码、跑命令；**secrets masking**、shell sandbox；支持 33 家 model provider（自己的 key）或本地 Ollama/LM Studio；**Vortex**（连接 SonarQube Cloud/Server，把 coding guidelines、依赖检查、**agentic analysis（改完自动用 SonarQube 分析改动）** 带进 agent loop）。
- **Headless（关键）**：
  - `tirion --prompt "…"`（`-p`）非交互一轮，答案到 stdout 后退出；`tirion --prompt -` 从 stdin 读 prompt（可配合 `--prompt @file`）。
  - `--format result-json --result-file <f>`：结束后写一个 JSON，含 `final_text`、`outcome.status`（completed/incomplete/failed/cancelled）、`usage`、`incomplete.had_tool_successes`、以及（开 Vortex 时）`vortex.phase` / `vortex.analysis.{scope, trigger, issues, findings, change_status, analyzed_file_count, …}`。
  - 其它有用 flag：`--cd/-C <dir>`、`--access workspace`（默认）、`--prompt-permission-mode fail-on-ask|auto-approve-ask|allow-and-record`、`--timeout <seconds>`、`--output-last-message/-o <file>`、`--max-model-requests N`、`--no-subagents`、`--allow-network`、`--output-schema`。
  - 退出码：0 完成；1 未完成/失败（看 `outcome.reason` / `error`）；2/3 参数或命令错；75 连接失败；130/143 被中断。`--resume <sess_id>` 可以续会话。
  - **Vortex headless 连接**：环境变量 `TIRION_VORTEX_TOKEN`、`TIRION_VORTEX_CLOUD=eu|us`、`TIRION_VORTEX_ORGANIZATION`、`TIRION_VORTEX_PROJECT`（或 `tirion vortex setup --cloud eu --organization … --project …`，token 走 stdin）；`tirion vortex status` 可查就绪；`--prompt` 的 result-json 里看 `.vortex.analysis.change_status == "clean"`。**Vortex 需要组织/Server 开通**，没开通时 Tirion 照常跑只是没有 Vortex 检查（我们的设计是「Vortex 可用就用，不可用也有自己的 SonarQube gate 步骤兜底」）。
  - `AGENTS.md`（repo 根）会被 Tirion 自动读入，用来告诉它本仓库怎么 build/test/改——已写好 `work/night-shift/AGENTS.md`。
  - 安装脚本 `install.sh`：Linux 需要 glibc ≥2.31 + **gpg/gpgv**（校验 manifest 签名）；本环境没装 gpg，但我们直接从 GitHub Releases 下载 + 核对 `.sha256` 成功。
- **本地运行可行性（重要发现）**：❌ **本 /workspace 里装不了**。
  - Linux x86_64 musl 包 `tirion-x86_64-unknown-linux-musl.tar.gz` 287.8 MB，解压后 `tirion` 单文件 **640,391,872 B（610 MiB）**（ELF：`.text` 423 MB + `.rodata` 157 MB，无法靠 strip 压到 512 MiB 内）。
  - 本沙箱 `RLIMIT_FSIZE` 软硬上限都是 **536,870,912 B（512 MiB）**，`ulimit -f unlimited` 报 `Operation not permitted`；memfd 写入也在 512 MiB 处 `EFBIG`。→ tar 解压必失败（截断到 512 MiB）。
  - 结论：**Tirion 要在宿主机/另一台机器安装**（E2B 沙箱、InstaBox 免费 4C/8G VM、Lightning AI、用户自己的电脑都可以）。这也意味着「用 Tirion 建项目」这一步应在宿主机上做（或至少用 Tirion 跑修复/演示）。
  - 免费模型搭配：Tirion 用 `GEMINI_API_KEY` 之类的自有 key 即可（文档：任意 provider 或本地 Ollama）；需注意 Tirion 自己在 Linux 需要非 root、`$HOME/.local/bin` 安装、可 `TIRION_INSTALL_DIR` / `TIRION_HOME` 指定。

### 2.3 SonarQube Cloud（质量门与 API）

- 免费档对 public repo 开放，GitHub 登录即可建组织/导入项目；默认质量门 **Sonar way**（规则要求不得改弱，我们用默认门）。
- 默认 Sonar way 对新代码的关注点（决定 CI 必须做对的事）：**新代码覆盖率 ≥ 80%（`new_coverage`）**、重复率 ≤ 3%、新 issues 的 Reliability/Security/Maintainability 评级 A、Security Hotspots 100% reviewed 等 → **必须上传覆盖率**（用 Node 22 内置 `--experimental-test-coverage --test-reporter=lcov` 生成 `coverage/lcov.info`，`sonar.javascript.lcov.reportPaths=coverage/lcov.info`）。
- 我们的 CI（`.github/workflows/ci.yml`）：`npm ci` → `npm run test:coverage` → `SonarSource/sonarqube-scan-action@v9`（v9.0.0 于 2026-12-16 发布，需 `SONAR_TOKEN` secret）→ `sonar-project.properties` 里 `sonar.qualitygate.wait=true`（scanner 自身等门，PR 上变红灯直到 SonarQube 通过）。
- Web API（已封装在 `src/sonar.ts`，用本地假服务器测过）：
  - `GET /api/issues/search?organization=<org>&componentKeys=<projectKey>&resolved=false&types=CODE_SMELL,BUG,VULNERABILITY&p=1&ps=100` → `{total, paging, issues:[{key, rule, type, severity, component, line, message, …}]}`。
  - `GET /api/qualitygates/project_status?projectKey=<key>&pullRequest=<n>`（分支用 `&branch=main`）→ `{projectStatus:{status: "OK"|"ERROR"|"WARN"|"NONE", conditions:[{metricKey, status, comparator, errorThreshold, actualValue}], ignoredConditions}}`；PR 尚未分析完返回 `NONE`。鉴权 `Authorization: Bearer <token>`（token 需对项目有 Browse；Cloud 的 org 成员可用个人 user token）。
- 导入后项目 key 形如 `<org>_<repo>`（我们默认 `nuomi8-ai_owlshift`，org `nuomi8-ai`——需按 SonarQube Cloud 实际生成值改 `.env` / `sonar-project.properties`）。
- 首次分析需要在 SonarQube Cloud 后台选 **CI-based analysis**（跟我们的 GitHub Actions 配合）或 Automatic Analysis。因为要上传 lcov 覆盖率，必须走 CI-based + GitHub Actions。

### 2.4 本环境约束与已有资源（已实测）

| 项目 | 结果 |
| --- | --- |
| Node / npm | 原本没有 → 已装 **Node v22.24.0 / npm 10.9.9** 到 `/workspace/.local/toolchains/node-22`（PATH 加 `.../node-22/bin`） |
| Node 原生 TS | ✅ 22.24 直接 `node src/main.ts` 跑 `.ts`（需只用可 strip 语法：无 enum/namespace/构造参数属性；import 带 `.ts`） |
| 网络 | github/raw、api.github、npm、nodejs.org、codeload、sonarcloud、tirioncode 均可达；git clone 被 403（**子代理会话里 GitHub 未连接**，`gh auth status` token 无效；main 代理那边应可用 GitHub 集成或浏览器） |
| 磁盘/内存 | /workspace 251 GB 可用；内存 4 GB（可用 ~2.9 GB）；`/tmp` 是 **128 MB tmpfs 且每次 shell 调用不共享**（测试用 `mkdtemp(tmpdir())` 没问题，但跨调用调试要把 `TMPDIR` 指到 /workspace 下） |
| 进程限制 | **CPU time 300 s/进程**（`ulimit -t`）、**文件 512 MiB/文件**（`ulimit -f`）、进程数 256、nofile 1024；**shell 工具单次 300 s 超时、非交互、不适合常驻后台** → 6h 运行必须换宿主机 |
| gpg/gpgv | 没装（Tirion 官方 install.sh 在 Linux 上要它校验签名；我们改为手工下载 + 校验 `.sha256`） |
| gh CLI | 二进制在，但 **未登录**（token 无效）→ 代码只是把 `GITHUB_TOKEN` 当 env 用（REST + git extraheader），不依赖 gh |
| 免费模型 | `GEMINI_API_KEY`（vault，免费档）实测可用：`google:gemini-3.5-flash-lite` 经 Omega `createProviderFromModel` 跑通 Scout→brief→Keeper→Scribe（9.5 s，1 个 issue 合并）；vault 还有 `GROQ_API_KEY`、`OPENROUTER_API_KEY`（14 个 free 模型 50 次/天）、`CLOUDFLARE_API_TOKEN`、`DEEPINFRA_API_KEY`、`SILICONFLOW_API_KEY`、`HYPERBOLIC_API_KEY`、`SCALEDOWN_API_KEY` 等可作备用 |
| E2B | vault 有 `E2B_API_KEY`（Hobby $100 一次性额度，到 2028-01-01）→ 6h 宿主机首选 |
| 其他可用机器 | InstaBox 免费 VM（4C/8G，30 分钟无操作自动暂停）、Lightning AI（4C/16G，空闲即停）、SnapDeploy（512MB，会休眠）；GratisVPS 仍在 Pending |
| 仓库/账号 | GitHub `@nuomi8-ai`（vault `github.com`），WeMakeDevs 账号已建（onboarding 缺姓/职业/学校，**注册 hackathon 的 Register 按钮还没点**）；SonarQube Cloud 账号还没建 |

---

## 3. 项目设计：Owlshift

### 3.1 一句话 & 角色

> **Owlshift**：一个上班到天亮的 SonarQube 技术债夜班班组——**Scout** 挑 issue、**Tirion** 动手改、**Keeper** 把关、**Scribe** 写晨报；**Omega** 负责让这一切断电后还能接着干。

| 角色 | 类型 | 职责 |
| --- | --- | --- |
| **Scout**（`owlshift-scout`） | Omega agent（`runAgent` / workflow `agentStep`） | ① 每轮 triage：给候选 issue 打分/排风险，选出 ≤`per-round` 个；② 每个 issue 写一段精准的 Tirion 修复 brief。解析失败/模型离线时走确定性规则回退（按类型+严重度打分，VULNERABILITY=high 风险）。 |
| **Fixer**（Tirion） | 外部 CLI（headless） | 在 issue 专属 worktree 里按 brief + 原始 Sonar issue 修代码、跑测试、给总结；返回 `tirion-result.json`（含 Vortex 分析块）。 |
| **Keeper**（`owlshift-keeper`） | Omega agent | 看证据（fix ok?、文件数、测试、gate、Vortex）给出 `approve / needs_human / reject` + 晨报要点；离线回退 `defaultVerdict()`。 |
| **Scribe**（`owlshift-scribe`） | Omega agent | 用当晚事实写晨报的「The night in a sentence」段落（不许编）；离线回退模板。 |

### 3.2 每个 issue 的 Omega workflow（`src/workflow.ts`）

`defineWorkflow({ id: "owlshift-issue-shift" })`，**9 个 superstep**（每步一个节点）：

```
issue ─▶ prepare ─▶ brief ─▶ fix ─▶ verify ─▶ open_pr ─▶ gate ─▶ keeper ─▶ land ─▶ done
         │          │        │      │         │          │        │        │
   git worktree   Scout   Tirion  npm test   commit+push  poll       Keeper  ledger+
   + branch       brief   CLI     in wt      reuse PR     PR gate    verdict memory
   (idempotent)   agent   (45min)            (find first) (15min)            (+merge only
                 (LLM)                                                     gate OK & low-risk)
```

- 每个工具只在磁盘 artifact 上「读→判断→写」：`workorder.json`、`brief.md`、`fix-result.json`、`fix.patch`、`verify-result.json`、`pr-result.json`、`gate-result.json`、`outcome.json`（全在 `runs/state/issues/<key>/`；Tirion 的 prompt/result 在 `runs/artifacts/<key>/`）。
- 任一步提前失败（Tirion 失败/超时、测试不过、没开成 PR、gate 红/超时）**不会让 workflow 抛异常**：后续步骤看到前置 artifact 标记就短路 `skipped`，由 `land_outcome` 把结果如实写成 `failed / needs_review / merged` 并进 ledger + 晨报。→ 一个 issue 失败不会拖垮整夜。
- 所有 6 个工具都 `annotations: { idempotent: true }`；`await_quality_gate` 还 `readOnly: true`。`open_pr` 先 `findOpenPullRequest(head=branch)` 再决定建不建，`tirion_fix` 先看 `fix-result.json` 是否已成功（成功则**不再调 Tirion**），`prepare_worktree` 已存在 worktree/branch 就复用。

### 3.3 持久化 / 断电恢复设计（Omega 25 分 + 20 分的关键）

四层记录，各管一件事，全部在本进程被 `SIGKILL` 后仍成立：

| 层 | 位置 | 谁写 | 作用 |
| --- | --- | --- | --- |
| **Omega workflow checkpoint** | `runs/state/issues/<key>/checkpoint.json`（`.tmp`+rename 原子写） | `AgentWorkflowRunner.onEvent("workflow.checkpointed")`（每个 superstep 后、下一步开始前被 await 写完） | 记录 `superstep / completedNodeIds / nextNodeIds / phase / state`。重启 `runner.resume(workflow, {input}, {checkpoint, runId})` 从 `nextNodeIds` 继续，**已完成的节点不会再执行**。 |
| **Omega 工具 journal** | `runs/state/issues/<key>/journal.jsonl`（`FileOmegaDurableTaskJournalStore`，`runId = owlshift-<safeKey>`） | 内置于 workflow tool 节点 | 已成功的 tool call 重启后直接回放（不重复副作用）；in-flight 被杀的 tool call 因 `idempotent: true` 允许重跑（工具自身再靠 artifact 幂等）。 |
| **夜间台账 ledger** | `runs/state/ledger.json`（原子写，每次读写都重读磁盘，避免多实例丢更新——已修） + 追加式 `runs/ledger.jsonl` | NightRunner / `land_outcome` | 哪些 issue 已经碰过（`queued/in_progress/merged/needs_review/failed/skipped`）、attempts、PR 号；**重启时 `pending()` 里的 `in_progress` 就是「断电留下的活」**；也阻止下一轮/下一夜重复挑同一个 issue。 |
| **Omega Memory** | `runs/state/memory.json`（AES-256-GCM 加密） | `land_outcome` | 每个结果一条 workspace 记忆（issue/规则/结果/原因）；Scout 的 hints 目前用 ledger 生成，记忆供后续检索与审计。 |

**恢复语义（已用真 SIGKILL 验证，见 §4）**：
- 启动时 → 扫 `ledger.pending()`：若状态是 `in_progress` 且有非 `finished` 的 checkpoint → 打日志 `[recover] found an unfinished work order after a crash: <key> ... superstep=5 … next=gate`。
- `processQueue` 看到 checkpoint → 不增加 attempts、不重新开 worktree，直接 `runner.resume(...)`；日志 `[resume] checkpoint found: continuing from step gate | … completed=issue,prepare,brief,fix,verify,open_pr next=gate`。
- **in-flight 那一步重新执行**（例如正卡在 `gate` 轮询，重启重新轮询；正卡在 `fix`，因 `fix-result.json` 不存在→允许因 idempotent 重跑 Tirion；如果 Tirion 已在被杀前写完 `fix-result.json`，重跑时 `tirion_fix` 直接复用结果、**不再调 Tirion**）。
- 完成后 checkpoint `phase=finished`，ledger 终态 → 第三次启动不会重做（测试也断言了这一点）。
- 为什么没上 `DurableRunController`：`DurableRunWorker` 只能执行「整段 agent run」，不能直接跑 workflow 图；而每步 checkpoint 的精确恢复正是评委要看的「no finished work repeated」。Omega 的 durable-run 概念我们以 `runAgent`（Scout/Scribe）调用方式保留，恢复主体用 `AgentWorkflowRunner` + journal（都是 Omega 官方文档推荐做法，对应 cookbook 39/41/52）。

### 3.4 安全与边界（「真实团队愿意留它跑」20 分 + 规则「不得改弱 gate / 无 secrets」）

- **自动合并只限低风险**：`OWLSHIFT_AUTO_MERGE=low-risk`（默认）时，只有 `type=CODE_SMELL` 且 `severity ∈ {MAJOR,MINOR,INFO}`、Keeper 没 reject、测试通过、**PR 上 SonarQube 质量门 `OK`** 才调 `mergePullRequest`（squash）。`BUG / VULNERABILITY / BLOCKER / CRITICAL` 或 Keeper `needs_human`、或门没过/超时 → PR 保持打开、ledger `needs_review`、晨报「Needs you」列出。可设 `never`（全人工批）或 `always`。
- **Tirion 看不到 GitHub/Sonar 主 token**：`buildTirionEnv()` 白名单（PATH/HOME/TMPDIR/locale、模型 key、`TIRION_*`、`OMEGA_*`、`FAKE_TIRION_*`），`GITHUB_TOKEN`、`SONAR_TOKEN` 不进子进程；Vortex 需要时只给 `TIRION_VORTEX_*`。push 用 env 级 `GIT_CONFIG_KEY_0=http.https://github.com/.extraheader`（token 不进 argv，日志里 `[redacted]`）。
- **不改 gate / sonar 配置**：`sonar-project.properties` 只用默认 Sonar way 门，`sonar.qualitygate.wait=true`；`AGENTS.md` 明令 coding agent 不得改弱配置，要修代码。
- **预算与护栏**：每夜最多 `MAX_ISSUES_PER_NIGHT=6`、每轮 `MAX_ISSUES_PER_ROUND=2`、单 issue 最多 `MAX_ATTEMPTS=2` 次；Tirion 45 分钟超时；测试 10 分钟超时；gate 15 分钟超时；`OWLSHIFT_DRY_RUN=1` 不 push 不建 PR 不合。
- **无 secrets 入库**：`.gitignore` 忽略 `.env`、`node_modules/`、`.owlshift/`、`runs/state/`、`runs/artifacts/`（artifact 里可能有 Tirion 输出）；提交的只有 `runs/night-shift.log`、`events.jsonl`、`ledger.jsonl`、`checkpoints.jsonl`、`morning-report-*.md`。README 提醒 token 走环境变量。
- **只动目标 repo 的 worktree**：每 issue 一个 `owlshift/<issueKey>` 分支 + `.owlshift/worktrees/<key>`；main 分支不直接写。

### 3.5 晨报（Best Morning Report 加分项）

`runs/morning-report-<YYYY-MM-DD>.md`：标题 → **The night in a sentence**（Scribe 写的 3–5 句，诚实写失败/跳过）→ 表格（issue 链接 / rule / ✅ merged · 🟡 needs you · ❌ failed / PR 链接）→ **SonarQube quality gate**（main + 每个 PR）→ **Needs you**（待你批准的 PR 清单）→ **Honest notes**（失败的写原因）→ **Night stats**（开始/结束时间、rounds、heartbeats、crashes recovered）+ 日志亮点。离线回退模板已很完整（见 §4 输出）。

### 3.6 6 小时无人值守节奏 & token 预算

- 默认 `OWLSHIFT_DURATION_HOURS=6.5`（比 6 小时留 30 分钟余量），`ROUND_MINUTES=20` → 约 19–20 轮。每轮：`scoutRound`（列 Sonar issues → LLM Scout 或规则挑 ≤2 个新 issue 入队）→ `processQueue`（逐个 issue 跑/续 workflow）→ `checkMainGate`（读 main 门状态，日志写 `sonarqube quality gate (main): PASSED`）→ `heartbeat` 日志（「crew alive」）→ 睡到下一轮。**即使整夜没有新 issue，也会每 20 分钟留一条带时间戳的心跳 + 门状态**，日志持续 6.5 小时（真实、可验证、不伪造）。
- 每轮都重新 `listIssues`：SonarQube 分析是异步的，新 issue 可能中途出现；ledger 保证不重挑已碰过的。
- **模型调用量**（免费档足够）：每轮 Scout 1 次；每个 issue brief 1 次 + Keeper 1 次；收尾 Scribe 1 次。一夜 6 个 issue、20 轮 ≈ 20 + 12 + 1 = **33 次** 小调用（Gemini 3.5 flash-lite 免费档；如限流自动回退到确定性规则，不阻塞）。Tirion 侧每个 issue 1 次会话（用同一 `GEMINI_API_KEY` 或别的 key；也可换 Groq/OpenRouter free）。
- 真实 6h 运行的日志/晨报落在 `runs/`，结束后 `git add runs/ && git commit && git push` → 满足「Save the log in a runs/ folder in your repo」。

---

## 4. 本地验证结果（本 run 已实测）

环境：`/workspace/.local/toolchains/node-22/bin`（Node v22.24.0），项目 `work/night-shift/`。

| 检查 | 结果 |
| --- | --- |
| `npm install`（omega-core/sdk/memory 1.5.0） | ✅ 4 packages，58 MB |
| `npm test`（`node --test test/*.test.ts`） | ✅ **57 tests / 57 pass / 0 fail**（约 13.5 s） |
| `npm run test:coverage` | ✅ `coverage/lcov.info` 生成；**src/ 行覆盖率 95.7%**（2932/3064）；全文件 97.05% |
| 测试清单 | `logger` `state` `agents` `sonar` `tirion` `gitops` `github` `workflow`（3 条：正常合并 / gate 红→needs_review / dry-run） `night`（6 条：一轮两 issue 全流程到 merged+晨报、第二夜不重挑、轮次按间隔与 deadline 循环、Sonar 断网仍出晨报、空 runs 目录、隔离） `cli`（5 条） `crash`（1 条：**真 SIGKILL**） |
| **Pull-the-plug 测试**（`test/crash.test.ts`，~5 s） | 子进程 `src/main.ts night --once` 在 `gate` 轮询时被 **SIGKILL** → 断言 checkpoint `superstep=5, completed=[issue,prepare,brief,fix,verify,open_pr], next=[gate]`、ledger=`in_progress` → 假 Sonar 放行 → `src/main.ts resume` 退出 0 → 日志含 `[recover] … after a crash`、`[resume] checkpoint found: continuing from step gate …`；`handing issue to Tirion` 仅 **1 次**、`running tests` 仅 1 次、`opened pull request` 仅 1 次；最终 `merged`、`attempts` 仍为 1；第三次 `resume` 不重做 |
| **`npm run plug-pull`**（`scripts/plug-pull-demo.mjs`，人看版） | ✅ 跑通：打印 1 开始→2 SIGKILL 与 checkpoint 证据→3 resume 日志→4 证据（Tirion 调用 1 次、artifacts 不变、ledger merged、晨报全文截选） |
| **真实模型冒烟**（免费档 Gemini，1 次小跑 9.5 s，~5 次调用） | ✅ `google:gemini-3.5-flash-lite`：Scout 选出 issue（`source=scout-agent`，score 95）→ brief → 假 Tirion 修 → 测试过 → gate OK → Keeper 给 `approve` 摘要 → `merged` → Scribe 写晨报段落（修复了两个真实问题：workflow 里注册 provider、Scribe 标题重复） |
| `node src/main.ts doctor` | ✅ 在本沙箱如实报 ✓node ✓git ✓model… / ⚠tirion（无二进制，符合上文发现）/ ⚠sonar token（未设）/ ⚠github token（未设）/ ⚠repository（未 git init 时） |
| 未做（按 brief） | ❌ 未建/推 GitHub 公开仓库；❌ 未建 SonarQube Cloud 项目；❌ 未花钱；❌ 未安装真实 Tirion（受 512 MiB 限制）；❌ 未跑真实 6h 夜班 |

一键复跑：

```bash
export PATH=/workspace/.local/toolchains/node-22/bin:$PATH
cd /workspace/work/night-shift
npm test            # 57 tests
npm run plug-pull   # 看 pull-the-plug 演示
# 真实模型冒烟（用 vault 的免费 GEMINI_API_KEY）：
GEMINI_API_KEY="$GEMINI_API_KEY" OWLSHIFT_MODEL=google:gemini-3.5-flash-lite node src/main.ts doctor
```

---

## 5. 待办：接下来的外部操作（按顺序，主代理/用户侧）

> 说明：这些涉及「公开仓库 / 账号 / 花钱或长时间占用机器」，本次 brief 明确不做；下面给出**具体做法**，主代理可以直接执行或转成后续 handoff。

### 5.1 建公开仓库并首推（主代理；GitHub 集成在 main 侧可用）
1. ✅ 2026-12-18 完成：在 GitHub `@nuomi8-ai` 下建 **public** 仓库 `owlshift`（license MIT，README 已有）并首推 `main`（commit `79b66768`）。远程 `origin` = https://github.com/nuomi8-ai/owlshift.git。
2. ✅ 已确认 `.env`、`node_modules/`、`runs/state/`、`_research/` 不入库（`.gitignore` 已写；远端树 44 个文件，无上述路径）。
3. ✅ GitHub Actions 已启用，repo Secrets → Actions 已新增 **`SONAR_TOKEN`**（经 API 加密写入，2026-12-18 10:46 UTC）。vault 中 `GITHUB_TOKEN_OWLSHIFT` = push / PR 自动化用 token（scope `repo, workflow, read:org`）。

### 5.2 SonarQube Cloud 导入（浏览器 / GitHub OAuth，免费）
1. ✅ 已用 GitHub `@nuomi8-ai` 登录 sonarcloud.io，Free plan，创建组织 `nuomi8-ai`。
2. ✅ 已导入 `nuomi8-ai/owlshift`：project key = **`nuomi8-ai_owlshift`**（与 `sonar-project.properties`、`.env.example` 一致，无需改）。项目页：https://sonarcloud.io/project/overview?id=nuomi8-ai_owlshift
3. ✅ 分析方式已切到 **CI-based analysis（GitHub Actions）**（Automatic Analysis 已关闭）；SonarQubeCloud GitHub App 已安装到 `nuomi8-ai/owlshift`（仅此 repo）。
4. ✅ 已生成 user token（名字 `owlshift-night-crew`，30 天有效至 2027-01-16）→ 存 vault `SONAR_TOKEN`，并写入 GitHub repo secret `SONAR_TOKEN`。
5. ✅ 已触发 main 上 CI（run 50279102632）：Actions 绿，**Quality gate OK（PASSED）**，覆盖率 90.7%（lcov 正常解析，见顶部更新）。

### 5.3 装 Tirion（必须在别的机器，不能在本沙箱）
1. 推荐宿主机（见 5.4）上：
   ```bash
   curl -fsSL https://raw.githubusercontent.com/tirioncode/tirion/main/install.sh | sh -s -- --no-app   # Linux 需 gpg/gpgv
   export PATH="$HOME/.local/bin:$PATH"; tirion --version; tirion doctor
   ```
   若宿主机也没有 gpg：直接从 GitHub Releases 下 `tirion-x86_64-unknown-linux-musl.tar.gz` + 核对 `.sha256` 解压 `tirion` 到 `~/.local/bin/`（我们已在本沙箱验证 SHA-256 可核对）。
2. 配置模型：`tirion --prompt "Reply with exactly: tirion-ok" --build-base-model <model> --format result-json`（key 走 env，如 `GEMINI_API_KEY`；也支持 OpenRouter/Groq/Ollama）。
3. （可选，加分）Vortex：`TIRION_VORTEX_CLOUD=eu|us`、`TIRION_VORTEX_ORGANIZATION=nuomi8-ai`、`TIRION_VORTEX_PROJECT=<projectKey>`、`TIRION_VORTEX_TOKEN=<SONAR_TOKEN>` 放在跑夜班的 env 里；`tirion vortex status` 退出 0 表示就绪。组织若没开通 Vortex，Tirion 会照常跑（结果里没有 vortex 块，我们的代码已容错）。
4. 在宿主机 `git clone` owlshift（要能 push：给 `GITHUB_TOKEN` 细粒度 PAT：Contents R/W、Pull requests R/W、Issues Read；或在宿主机 `gh auth login` 并 `gh auth setup-git`）。

### 5.4 选 6 小时宿主机并跑真夜班（关键路径）
| 选项 | 可用性 | 评语 |
| --- | --- | --- |
| **E2B 沙箱**（vault `E2B_API_KEY`，$100 额度到 2028） | ✅ 首选 | Node 22 + 有公网 + 有磁盘；一次性起一个沙箱，装 Node/Tirion、clone repo、`.env` 配好，`nohup node src/main.ts night > runs/stdout.log 2>&1 &`，沙箱超时设 7–8h（或心跳续期），结束时 `git add runs && git commit && git push`。按 vCPU 计费，一夜 1–2 vCPU 约 $0.5–2，额度足够。**先做 10 分钟试跑 + 一次 kill -9 演练**。 |
| InstaBox 免费 VM（4C/8G） | 备选 | 免费，但「30 分钟无操作自动暂停」——需要确认跑进程算不算「操作」；可能得每 <30 min 有活动。有 root，Tirion 好装。 |
| Lightning AI / Colab | 备选 | 空闲即停，风险同 InstaBox。 |
| **GitHub Actions** | 兜底 | 单 job 最长 6h 会被取消：可在 5h50m 主动收尾并 push 日志/checkpoint，再 `workflow_dispatch` 紧接着续 30–60 min（`resume` 自动接 checkpoint），但「连续 6 小时」的连续性稍弱、评审可能挑刺；另 Actions 机器没有 `TIRION_VORTEX_*` 之类问题，但每次 job 环境是新的（需要把仓库 clone + runs/ 下载回来续）。**只作兜底**。 |
| 用户本人的电脑 / 云电脑 | 可选 | 需用户出面且要装 Node/Tirion；不打扰用户优先。 |

**真夜班前检查**：`node src/main.ts doctor` 全 ✓（或只剩可接受的 ⚠）；先 `OWLSHIFT_DRY_RUN=1 OWLSHIFT_ONCE=1 node src/main.ts night` 跑一轮看日志；再 `OWLSHIFT_ONCE=1` 真跑 1 个 issue 看 PR + gate 是否顺（SonarQube 首次 PR 分析要等 GitHub App 装饰，可能要 1–3 分钟 ↔ `OWLSHIFT_GATE_TIMEOUT_MS` 可设 20 分钟）；然后正式 `node src/main.ts night`（6.5h）。中途**故意 `kill -9` 一次**做真实 pull-the-plug（日志留证），再启动 `resume`（或直接再 `night`，开机自动续）。结束把 `runs/night-shift.log`、`runs/morning-report-*.md`、`runs/ledger.jsonl` 提交。

### 5.5 提交材料
- [ ] 公开 repo + README（已有）+ MIT LICENSE（已有）+ 无 secrets
- [ ] SonarQube Cloud 项目链接 + main 分支 quality gate 通过截图/link
- [ ] `runs/` 里的 ≥6h 日志（和晨报）
- [ ] **≤3 分钟视频**（脚本见下）
- [ ] 反馈表（Tirion & Omega：what worked / broke / missing）——链接在赛事页 Resources 标签，需登录态查看
- [ ] WeMakeDevs 账号补完 onboarding（**缺 Last name / Job title / Company or College**，Country/DOB 可从资料推；这些需用户或主代理填）+ 在 Night Shift 页点 **Register**
- [ ] 可选加分：X 提到 `@SonarSource @FutureAGI_ @WeMakeDevs` + LinkedIn 同帖（提交时贴两条链接）；Best Morning Report 已内建在我们的晨报里

**3 分钟视频脚本（建议）**
1. 0:00–0:20 问题与一句话介绍（屏幕：README 头部 + 晨报）。
2. 0:20–0:50 **Tirion**：在仓库里用 Tirion（真 CLI 或桌面）对 `src/`/`AGENTS.md` 做一次真实改动（例如让它修一个 Sonar issue 或加一条规则），展示 `tirion --prompt … --format result-json` 的 result 与 Vortex 行（若有）。
3. 0:50–1:30 **agents 运行**：`tail -f runs/night-shift.log` 滚动展示 triage → Tirion finished → tests passed → PR opened → gate polling → PASSED → outcome recorded；切到 GitHub PR 与 SonarQube 项目页展示 gate。
4. 1:30–2:20 **pull-the-plug**：`kill -9 <pid>` → 重启 `node src/main.ts resume` → 高亮 `[recover] … after a crash`、`[resume] checkpoint found: continuing from step gate …`、`Tirion 调用仅 1 次`（`grep -c "handing issue to Tirion" runs/night-shift.log`）。
5. 2:20–3:00 **晨报**：打开 `runs/morning-report-<date>.md`，讲 Needs you / Honest notes；结尾一句「Build with Tirion. Run on Omega.」

---

## 6. 风险与对策

| # | 风险 | 对策 |
| --- | --- | --- |
| R1 | **Tirion 装不进本沙箱**（610MiB vs 512MiB） | 已确认；在 E2B/VM/本机装。演示视频里「Tirion 建项目」的那一段也应在宿主机录（或用 Tirion Desktop 在用户电脑录一段真实会话）。 |
| R2 | 6h 宿主机中途失败/被杀 | 设计即为此：`resume`/重启自动续；每 20 分钟心跳；如果机器彻底没了，可用 `runs/state/`（checkpoint+journal+ledger）恢复到新机器——**记得把 `runs/state/` 也一起带走**（它在 gitignore 里，不会进 repo，但复制到新机器即可续跑；或临时把 `runs/state/` 提交，但里面可能有 Tirion 输出，谨慎）。 |
| R3 | SonarQube lcov 路径解析不对/覆盖率显示 0% → 门红 | 提交前给 Sonar 一份 `sonar-project.properties` 里加 `sonar.javascript.lcov.reportPaths=coverage/lcov.info` 并确保 CI 先跑出 coverage；若仍 0%，把 lcov 里的 `SF:` 前缀改成绝对路径（脚本可加 sed）或在 `test:coverage` 后用 `sonar-scanner` 的 `sonar.projectBaseDir=.`。首次推送后立刻看 SonarQube 的 Coverage。
| R4 | SonarQube Cloud 免费组织没有 Vortex | Tirion 自动降级（无 vortex 块）；我们自己的 `await_quality_gate` 仍然卡门 → 不影响 best-tier 叙事（「SonarQube 不过不合并」）。 |
| R5 | 免费模型配额被 6h 用光 | 每轮回退确定性规则（不调用模型也能 triage/verdict/模板晨报）；必要时换 `GROQ_API_KEY`/`OPENROUTER_API_KEY`（50 次/天）/`DEEPINFRA_API_KEY`；Tirion 也可换 Ollama 本地或别的 key。 |
| R6 | PR 自动合并把 main 弄坏 | 只自动合 `CODE_SMELL` MAJOR/MINOR/INFO + 测试过 + gate OK + Keeper 非 reject；`merge` 失败则 PR 留人工；main 的分支保护（可选开启）只允许通过检查的 PR。 |
| R7 | `main` 的 quality gate 因为「新代码=全部代码」的覆盖率/新 issues 变红 | 本地已有 95.7% 行覆盖；提交前在 SonarQube 看 main 门；CI 的 `sonar.qualitygate.wait=true` 会在门红时直接挡 Actions。 |
| R8 | 日志被判「不真实/摆拍」 | 我们跑真夜班（真 SonarQube、真 Tirion、真 PR）；日志含真实时间戳/PR 号/commit sha/Tirion 结果文件；不手改日志。 |
| R9 | 仓促提交缺件 | 用 §5.5 清单逐项勾；截止 2026-12-24 02:29 CST，最迟 23 日晚完成视频与提交。 |

---

## 7. 建议时间线（CST）

- **12-18 今晚–12-19 上午**：主代理/用户：建公开 repo → SonarQube Cloud 导入 → 配 secret → 触发 CI 看门绿；装 E2B 沙箱、Node 22、Tirion、`doctor` 全绿；`OWLSHIFT_ONCE=1` 真跑 1 个 issue（真实 PR + gate）。
- **12-19 晚**：正式开 6.5h 夜班（中途故意 `kill -9` 一次），次日早上 push `runs/`。
- **12-20**：看晨报、修一修暴露的问题；若需要可再跑一夜（不必须，8 天窗口内 1 次 ≥6h 即可）。
- **12-21–12-22**：录 3 分钟视频（含 Tirion 建项目、agents 运行、pull-the-plug）；填反馈表；写 X/LinkedIn 贴（可选）。
- **12-23 晚（最迟 23:30 CST，别赶 02:29）**：提交 repo / SonarQube 链接 / 视频 / 日志 / 反馈表 / 社交链接。

---

## 8. 文件索引 & 参考

**本次产出（`work/night-shift/`）**：`PLAN.md`（本文）、`README.md`、`AGENTS.md`、`LICENSE`（MIT）、`.env.example`、`.gitignore`、`package.json`、`package-lock.json`、`sonar-project.properties`、`.github/workflows/ci.yml`、`src/{main,night,workflow,tools,agents,tirion,sonar,github,gitops,state,logger,report,config}.ts`、`test/{helpers,logger,state,agents,sonar,tirion,gitops,github,workflow,night,cli,crash}.test.ts`、`scripts/{plug-pull-demo.mjs,fake-tirion.mjs,fake-tirion-fixes.json,fake-sonar-fixture.json}`、`demo-target/`、`runs/README.md`。
**调研原始资料**：`work/night-shift/_research/`（omega 源码浅拷贝、tirion 仓库、tirion 文档文本 `tdocs/*.txt`、hackathon 页面 `ns.html` / `ns-rules.html`、sonar 页面）——可删，约 400 MB；`_research/omega` 里 `docs/public-docs/` 是最有用的离线文档。

**官方链接**：hackathon https://www.wemakedevs.org/hackathons/nightshift · 规则 `/nightshift/rules` · Omega https://github.com/future-agi/omega （docs `docs/public-docs/`，recipes 39/40/41/52）· Tirion https://github.com/tirioncode/tirion ，文档 https://www.tirioncode.com/docs/ ，Vortex headless https://www.tirioncode.com/reference/extending/vortex/ ，headless https://www.tirioncode.com/reference/automate/headless/ · SonarQube Cloud https://sonarcloud.io · scan action https://github.com/SonarSource/sonarqube-scan-action (v9)。
