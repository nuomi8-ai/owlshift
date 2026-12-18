import test from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  branchNameFor,
  collectDiff,
  commitAll,
  currentBranch,
  ensureWorktree,
  git,
  gitVersion,
  pushBranch,
  removeWorktree,
  revParse,
  runCommand,
} from "../src/gitops.ts";
import { makeTempRepo, tempDir } from "./helpers.ts";

test("runCommand captures output and exit codes without throwing", async () => {
  const ok = await runCommand("sh", ["-c", "echo hi"]);
  assert.equal(ok.code, 0);
  assert.equal(ok.stdout.trim(), "hi");
  const bad = await runCommand("sh", ["-c", "echo oops >&2; exit 3"]);
  assert.equal(bad.code, 3);
  assert.match(bad.stderr, /oops/);
});

test("gitVersion reports the installed git", async () => {
  assert.match(await gitVersion(), /^git version /);
});

test("ensureWorktree creates a branch worktree once and reuses it afterwards", async () => {
  const repo = makeTempRepo();
  const worktreeRoot = join(repo.root, "worktrees");
  const branch = branchNameFor("AY:key:1");
  assert.equal(branch, "owlshift/AY_key_1");

  const first = await ensureWorktree({ repoRoot: repo.dir, worktreeRoot, issueKey: "AY:key:1", branch, baseBranch: "main" });
  assert.equal(first.ok, true);
  assert.equal(first.reused, false);
  assert.equal(first.branch, branch);
  assert.equal(first.worktree, join(worktreeRoot, "AY_key_1"));
  assert.equal(existsSync(join(first.worktree, "src/ledger.js")), true);
  assert.equal(await currentBranch(first.worktree), branch);

  const second = await ensureWorktree({ repoRoot: repo.dir, worktreeRoot, issueKey: "AY:key:1", branch, baseBranch: "main" });
  assert.equal(second.ok, true);
  assert.equal(second.reused, true);
  assert.equal(second.worktree, first.worktree);
  await removeWorktree(repo.dir, first.worktree);
});

test("collectDiff, commitAll and pushBranch move a change to origin", async () => {
  const repo = makeTempRepo();
  const worktreeRoot = join(repo.root, "worktrees");
  const info = await ensureWorktree({ repoRoot: repo.dir, worktreeRoot, issueKey: "AYx1", branch: branchNameFor("AYx1"), baseBranch: "main" });
  assert.equal(info.ok, true);

  const clean = await collectDiff(info.worktree);
  assert.equal(clean.filesChanged, 0);
  const noop = await commitAll(info.worktree, "nothing");
  assert.equal(noop.committed, false);

  const file = join(info.worktree, "src/ledger.js");
  writeFileSync(file, readFileSync(file, "utf8").replace("if (item.qty == 0) {", "if (item.qty === 0) {"));
  const diff = await collectDiff(info.worktree);
  assert.equal(diff.filesChanged, 1);
  assert.deepEqual(diff.files, ["src/ledger.js"]);
  assert.match(diff.patch, /item\.qty === 0/);

  const commit = await commitAll(info.worktree, "fix(sonar): loose equality (AYx1)");
  assert.equal(commit.committed, true);
  assert.equal(commit.files, 1);
  assert.match(commit.sha ?? "", /^[0-9a-f]{40}$/);

  const push = await pushBranch(info.worktree, info.branch);
  assert.equal(push.ok, true);
  const remoteSha = (await git(repo.origin, ["rev-parse", `refs/heads/${info.branch}`])).stdout.trim();
  assert.equal(remoteSha, commit.sha);
  assert.equal(await revParse(repo.dir, `origin/${info.branch}`), commit.sha);
});

test("pushBranch reports a missing remote as a failure", async () => {
  const dir = tempDir();
  await runCommand("sh", ["-c", `git init -b main "${dir}/r" >/dev/null && git -C "${dir}/r" -c user.name=t -c user.email=t@e commit --allow-empty -m init >/dev/null`]);
  writeFileSync(join(dir, "r", "a.txt"), "hello");
  await git(join(dir, "r"), ["add", "-A"]);
  await git(join(dir, "r"), ["-c", "user.name=t", "-c", "user.email=t@e", "commit", "-m", "a"]);
  const push = await pushBranch(join(dir, "r"), "feature");
  assert.equal(push.ok, false);
  assert.match(push.error ?? "", /origin/i);
});
