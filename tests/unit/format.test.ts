import { describe, expect, it } from "vitest";
import { formatBytes, formatRelative } from "@/lib/format";

describe("byte formatting", () => {
  it("scales units and keeps the numbers readable", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(1024 * 1024)).toBe("1.00 MB");
  });
});

describe("relative time", () => {
  const now = new Date("2026-07-23T12:00:00.000Z").getTime();
  const ago = (seconds: number) => new Date(now - seconds * 1000).toISOString();

  it("describes recent and older moments", () => {
    expect(formatRelative(ago(1), now)).toBe("just now");
    expect(formatRelative(ago(30), now)).toBe("30s ago");
    expect(formatRelative(ago(120), now)).toBe("2m ago");
    expect(formatRelative(ago(7200), now)).toBe("2h ago");
    expect(formatRelative(ago(86400 * 3), now)).toBe("3d ago");
  });

  it("handles absent and malformed timestamps without throwing", () => {
    expect(formatRelative(null, now)).toBe("never");
    expect(formatRelative("not-a-date", now)).toBe("unknown");
  });
});
