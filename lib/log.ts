import { isTest } from "./env";

/**
 * Structured single-line JSON logger.
 *
 * Deliberately dependency-free and deliberately narrow: it records request
 * metadata only. Captured headers and bodies are never logged — they routinely
 * contain signing secrets and personal data (see docs/SECURITY.md, T9).
 */

export type LogLevel = "debug" | "info" | "warn" | "error";

export interface LogFields {
  [key: string]: string | number | boolean | null | undefined;
}

const LEVEL_ORDER: Record<LogLevel, number> = { debug: 10, info: 20, warn: 30, error: 40 };
const MIN_LEVEL: number = isTest ? LEVEL_ORDER.error : LEVEL_ORDER.info;

function emit(level: LogLevel, msg: string, fields: LogFields = {}): void {
  if (LEVEL_ORDER[level] < MIN_LEVEL) return;

  const line: Record<string, unknown> = { ts: new Date().toISOString(), level, msg };
  for (const [key, value] of Object.entries(fields)) {
    if (value !== undefined) line[key] = value;
  }

  const serialized = JSON.stringify(line);
  if (level === "error" || level === "warn") console.error(serialized);
  else console.log(serialized);
}

export const log = {
  debug: (msg: string, fields?: LogFields) => emit("debug", msg, fields),
  info: (msg: string, fields?: LogFields) => emit("info", msg, fields),
  warn: (msg: string, fields?: LogFields) => emit("warn", msg, fields),
  error: (msg: string, fields?: LogFields) => emit("error", msg, fields),
};

/** Normalises unknown thrown values into a safe, loggable message. */
export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  if (typeof error === "string") return error;
  return "unknown error";
}
