import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { childLogger, createLogger, formatFields, isoNow } from "../src/logger.ts";
import { tempDir } from "./helpers.ts";

test("isoNow formats UTC to one-second resolution", () => {
  assert.equal(isoNow(new Date("2026-12-19T02:14:05.987Z")), "2026-12-19T02:14:05Z");
});

test("formatFields quotes values with spaces or equals signs", () => {
  assert.equal(formatFields({ issue: "AYx1", files: 2 }), " | issue=AYx1 files=2");
  assert.equal(formatFields({ note: "two words", flag: true, missing: undefined }), ' | note="two words" flag=true');
  assert.equal(formatFields({}), "");
  assert.equal(formatFields(undefined), "");
});

test("logger appends timestamped lines and mirrors them as JSON events", () => {
  const dir = tempDir();
  const logFile = join(dir, "night-shift.log");
  const eventsFile = join(dir, "events.jsonl");
  let tick = 0;
  const logger = createLogger({
    logFile,
    eventsFile,
    now: () => new Date(Date.UTC(2026, 11, 19, 2, 14, 0) + tick++ * 1000),
  });
  logger.line("triage", "picked two issues", { count: 2 });
  logger.line("shift", "line with\nnewline");
  logger.event("custom.event", { value: 42 });

  const lines = readFileSync(logFile, "utf8").trim().split("\n");
  assert.equal(lines.length, 2);
  assert.equal(lines[0], "[2026-12-19T02:14:00Z] [triage] picked two issues | count=2");
  assert.equal(lines[1], "[2026-12-19T02:14:01Z] [shift] line with newline");

  const events = readFileSync(eventsFile, "utf8").trim().split("\n").map((line) => JSON.parse(line) as Record<string, unknown>);
  assert.equal(events.length, 3);
  assert.equal(events[0]?.event, "log");
  assert.equal(events[0]?.count, 2);
  assert.equal(events[2]?.event, "custom.event");
  assert.equal(events[2]?.value, 42);
});

test("childLogger prefixes the tag on every line", () => {
  const dir = tempDir();
  const parent = createLogger({ logFile: join(dir, "night-shift.log") });
  const child = childLogger(parent, "scout");
  child.line("triage", "hello");
  child.event("ping", { n: 1 });
  const text = readFileSync(join(dir, "night-shift.log"), "utf8");
  assert.match(text, /\[scout\] hello/);
});
