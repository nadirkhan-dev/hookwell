"use client";

import { Fragment, type ReactNode } from "react";

/**
 * Pretty-printer for JSON payloads.
 *
 * Built entirely from React elements — no `dangerouslySetInnerHTML`, no HTML
 * string assembly — so a hostile payload cannot become markup (docs/SECURITY.md T6).
 */

const INDENT = "  ";

function Punct({ children }: { children: ReactNode }) {
  return <span className="text-muted">{children}</span>;
}

function renderValue(value: unknown, depth: number, keyPrefix: string): ReactNode {
  if (value === null) return <span className="text-[var(--color-violet-signal)]">null</span>;

  switch (typeof value) {
    case "string":
      return <span className="text-[var(--color-verdant-500)]">{JSON.stringify(value)}</span>;
    case "number":
    case "bigint":
      return <span className="text-[var(--color-azure-signal)]">{String(value)}</span>;
    case "boolean":
      return <span className="text-[var(--color-violet-signal)]">{String(value)}</span>;
    default:
      break;
  }

  const pad = INDENT.repeat(depth + 1);
  const closePad = INDENT.repeat(depth);

  if (Array.isArray(value)) {
    if (value.length === 0) return <Punct>[]</Punct>;
    return (
      <>
        <Punct>[</Punct>
        {value.map((item, index) => (
          <Fragment key={`${keyPrefix}.${index}`}>
            {"\n"}
            {pad}
            {renderValue(item, depth + 1, `${keyPrefix}.${index}`)}
            {index < value.length - 1 && <Punct>,</Punct>}
          </Fragment>
        ))}
        {"\n"}
        {closePad}
        <Punct>]</Punct>
      </>
    );
  }

  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length === 0) return <Punct>{"{}"}</Punct>;

  return (
    <>
      <Punct>{"{"}</Punct>
      {entries.map(([key, item], index) => (
        <Fragment key={`${keyPrefix}.${key}`}>
          {"\n"}
          {pad}
          <span className="text-strong">{JSON.stringify(key)}</span>
          <Punct>: </Punct>
          {renderValue(item, depth + 1, `${keyPrefix}.${key}`)}
          {index < entries.length - 1 && <Punct>,</Punct>}
        </Fragment>
      ))}
      {"\n"}
      {closePad}
      <Punct>{"}"}</Punct>
    </>
  );
}

export function JsonView({ value }: { value: unknown }) {
  return (
    <pre className="scroll-thin overflow-auto whitespace-pre-wrap break-words p-4 font-mono text-xs leading-relaxed">
      {renderValue(value, 0, "$")}
    </pre>
  );
}

/** Parse JSON defensively; anything unparseable is shown as raw text instead. */
export function tryParseJson(text: string): { ok: true; value: unknown } | { ok: false } {
  const trimmed = text.trim();
  if (!trimmed.startsWith("{") && !trimmed.startsWith("[")) return { ok: false };
  try {
    return { ok: true, value: JSON.parse(trimmed) };
  } catch {
    return { ok: false };
  }
}
