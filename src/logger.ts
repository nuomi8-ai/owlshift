import { appendFileSync, mkdirSync } from "node:fs";
import { dirname } from "node:path";

/** A field value printed beside a log line. */
export type LogFieldValue = string | number | boolean | undefined | null;

/** Fields printed beside a log line, in order: `key=value key2=value2`. */
export type LogFields = Record<string, LogFieldValue>;

export interface LoggerOptions {
  /** Human-readable, timestamped night log (`runs/night-shift.log`). */
  readonly logFile: string;
  /** Structured JSON Lines mirror (`runs/events.jsonl`). */
  readonly eventsFile?: string;
  /** Also print each line to stdout (useful when watching a shift live). */
  readonly echo?: boolean;
  /** Clock override for tests. */
  readonly now?: () => Date;
}

export interface Logger {
  readonly logFile: string;
  readonly eventsFile?: string;
  /** Write one timestamped line to the night log and mirror it as a JSON event. */
  line(tag: string, message: string, fields?: LogFields): string;
  /** Write one structured event only (no human line). */
  event(type: string, data?: Record<string, unknown>): void;
}

/** `2026-12-18T09:20:00Z` — UTC, one-second resolution. */
export function isoNow(date: Date = new Date()): string {
  return date.toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function formatFields(fields?: LogFields): string {
  if (!fields) return "";
  const parts: string[] = [];
  for (const [key, value] of Object.entries(fields)) {
    if (value === undefined || value === null) continue;
    const text = String(value);
    const needsQuote = text.length === 0 || /[\s"=]/.test(text);
    parts.push(needsQuote ? `${key}="${text.replaceAll('"', "'")}"` : `${key}=${text}`);
  }
  return parts.length > 0 ? ` | ${parts.join(" ")}` : "";
}

export function ensureDirForFile(file: string): void {
  mkdirSync(dirname(file), { recursive: true });
}

/**
 * Create the append-only night logger. Every line is written synchronously so a
 * SIGKILL can never lose a line that was already logged: the log is the evidence
 * the agents worked unattended.
 */
export function createLogger(options: LoggerOptions): Logger {
  const now = options.now ?? (() => new Date());
  ensureDirForFile(options.logFile);
  if (options.eventsFile) ensureDirForFile(options.eventsFile);

  return {
    logFile: options.logFile,
    eventsFile: options.eventsFile,
    line(tag, message, fields) {
      const ts = isoNow(now());
      const cleanMessage = message.replaceAll("\n", " ").trim();
      const text = `[${ts}] [${tag}] ${cleanMessage}${formatFields(fields)}\n`;
      appendFileSync(options.logFile, text, "utf8");
      if (options.eventsFile) {
        const event = { ts, tag, event: "log", line: cleanMessage, ...(fields ?? {}) };
        appendFileSync(options.eventsFile, `${JSON.stringify(event)}\n`, "utf8");
      }
      if (options.echo) process.stdout.write(text);
      return text;
    },
    event(type, data) {
      if (!options.eventsFile) return;
      const ts = isoNow(now());
      appendFileSync(options.eventsFile, `${JSON.stringify({ ts, event: type, ...(data ?? {}) })}\n`, "utf8");
    },
  };
}

/** A logger whose lines carry `<parent>/<tag>` as their tag. */
export function childLogger(parent: Logger, tag: string): Logger {
  return {
    logFile: parent.logFile,
    eventsFile: parent.eventsFile,
    line: (_tag, message, fields) => parent.line(tag, message, fields),
    event: (type, data) => parent.event(type, { tag, ...(data ?? {}) }),
  };
}
