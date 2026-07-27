import { describe, expect, it } from "vitest";
import { toCurl } from "@/lib/curl";
import type { RequestDetail } from "@/lib/types";

function request(overrides: Partial<RequestDetail> = {}): RequestDetail {
  return {
    id: "rq_test",
    endpointId: "ep_test",
    method: "POST",
    path: "/h/amber-beacon-1a2b",
    query: "",
    headers: [["content-type", "application/json"]],
    body: '{"ok":true}',
    bodyEncoding: "utf8",
    bodyTruncated: false,
    contentType: "application/json",
    sizeBytes: 11,
    ip: "203.0.113.4",
    receivedAt: "2026-07-23T10:00:00.000Z",
    forwardStatus: null,
    forwardError: null,
    forwardDurationMs: null,
    ...overrides,
  };
}

describe("curl generation", () => {
  it("reproduces method, URL, headers, and body", () => {
    const command = toCurl(request(), { baseUrl: "http://localhost:4242" });
    expect(command).toContain("curl -X POST 'http://localhost:4242/h/amber-beacon-1a2b'");
    expect(command).toContain("-H 'content-type: application/json'");
    expect(command).toContain(`--data-binary '{"ok":true}'`);
  });

  it("appends the query string when one was captured", () => {
    const command = toCurl(request({ query: "a=1&b=2" }), { baseUrl: "http://x.test" });
    expect(command).toContain("'http://x.test/h/amber-beacon-1a2b?a=1&b=2'");
  });

  it("strips the trailing slash from the base URL", () => {
    expect(toCurl(request(), { baseUrl: "http://x.test/" })).toContain("'http://x.test/h/");
  });

  it("omits headers the runtime must recompute", () => {
    const command = toCurl(
      request({
        headers: [
          ["host", "evil.test"],
          ["content-length", "999"],
          ["connection", "keep-alive"],
          ["x-signature", "abc"],
        ],
      }),
    );
    // Assert on the -H lines only: "host:" also occurs inside "localhost:3000".
    const headerLines = command.split("\n").filter((line) => line.trim().startsWith("-H"));
    expect(headerLines).toHaveLength(1);
    expect(headerLines[0]).toContain("x-signature: abc");
  });

  it("escapes single quotes so a hostile payload cannot break out of the shell", () => {
    const command = toCurl(request({ body: `{"note":"it's ' injected'"}` }));
    // No bare quote may terminate the literal: every one is escaped as '\''
    const bodyLine = command.split("\n").find((line) => line.includes("--data-binary")) ?? "";
    expect(bodyLine).toContain(`'\\''`);
    expect(bodyLine).not.toMatch(/[^\\]'[^\\']*;/);
  });

  it("handles a payload that tries to inject a shell command", () => {
    const command = toCurl(request({ body: `'; rm -rf / #` }));
    expect(command).toContain(`'\\''; rm -rf / #'`);
  });

  it("writes binary bodies to a file instead of inlining them", () => {
    const command = toCurl(request({ bodyEncoding: "base64", body: "3q2+7w==" }));
    expect(command).toContain("base64 -d > body.bin");
    expect(command).toContain("--data-binary @body.bin");
    // The decode step is its own command, not a backslash continuation.
    expect(command.split("\n")[1]).toMatch(/^echo /);
  });

  it("notes when the body was dropped for exceeding the size limit", () => {
    const command = toCurl(request({ bodyTruncated: true }));
    expect(command).toContain("body omitted");
    expect(command).not.toContain("--data-binary");
  });

  it("emits no body flag for an empty body", () => {
    expect(toCurl(request({ body: "", method: "GET" }))).not.toContain("--data-binary");
  });
});
