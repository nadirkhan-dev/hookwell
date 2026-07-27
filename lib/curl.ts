import { isHopByHopHeader } from "./http";
import type { RequestDetail } from "./types";

/**
 * Render a captured request as a runnable `curl` command (FR-I3).
 *
 * The point is reproduction: paste it into a terminal and the exact same bytes
 * hit your handler. Quoting is single-quote based with the POSIX
 * `'\''` escape, which is safe for arbitrary payload content.
 */

function shellQuote(value: string): string {
  return `'${value.replaceAll("'", `'\\''`)}'`;
}

export interface CurlOptions {
  /** Target base, e.g. "http://localhost:3000". Defaults to a readable placeholder. */
  baseUrl?: string;
}

export function toCurl(request: RequestDetail, options: CurlOptions = {}): string {
  const base = (options.baseUrl ?? "http://localhost:3000").replace(/\/+$/, "");
  const url = `${base}${request.path}${request.query ? `?${request.query}` : ""}`;

  const lines: string[] = [`curl -X ${request.method} ${shellQuote(url)}`];

  for (const [name, value] of request.headers) {
    if (isHopByHopHeader(name)) continue;
    lines.push(`  -H ${shellQuote(`${name}: ${value}`)}`);
  }

  if (request.bodyTruncated) {
    lines.push(`  # body omitted: exceeded the capture size limit`);
  } else if (request.body.length > 0) {
    if (request.bodyEncoding === "base64") {
      // Binary payloads cannot be inlined safely; write them to a file first
      // and stream that in, so the bytes round-trip exactly.
      const command = [...lines, `  --data-binary @body.bin`].join(" \\\n");
      return [
        "# Binary body. Run this first to recreate it:",
        `echo ${shellQuote(request.body)} | base64 -d > body.bin`,
        "",
        command,
      ].join("\n");
    }
    lines.push(`  --data-binary ${shellQuote(request.body)}`);
  }

  return lines.join(" \\\n");
}
