import { describe, expect, it } from "vitest";
import { checkTarget, classifyAddress } from "@/lib/ssrf";

describe("SSRF guard — address classification", () => {
  it("recognises the private and reserved IPv4 ranges", () => {
    const blocked = [
      "127.0.0.1",
      "127.10.20.30",
      "10.0.0.1",
      "10.255.255.255",
      "172.16.0.1",
      "172.31.255.254",
      "192.168.1.1",
      "169.254.169.254", // cloud metadata
      "100.64.0.1",
      "0.0.0.0",
      "224.0.0.1",
    ];
    for (const address of blocked) {
      expect(classifyAddress(address), address).not.toBeNull();
    }
  });

  it("leaves public IPv4 addresses alone", () => {
    for (const address of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "192.169.0.1", "93.184.216.34"]) {
      expect(classifyAddress(address), address).toBeNull();
    }
  });

  it("recognises private IPv6, including IPv4-mapped forms", () => {
    for (const address of [
      "::1",
      "fc00::1",
      "fd12:3456::1",
      "fe80::1",
      "::ffff:127.0.0.1",
      "::ffff:10.1.2.3",
    ]) {
      expect(classifyAddress(address), address).not.toBeNull();
    }
    expect(classifyAddress("2606:4700:4700::1111")).toBeNull();
  });
});

describe("SSRF guard — target policy", () => {
  it("rejects non-http schemes whatever the policy", async () => {
    for (const url of ["file:///etc/passwd", "gopher://x", "ftp://host/f", "javascript:alert(1)"]) {
      await expect(checkTarget(url, true)).resolves.toMatchObject({ ok: false });
    }
  });

  it("rejects unparseable targets", async () => {
    await expect(checkTarget("not a url", true)).resolves.toMatchObject({ ok: false });
    await expect(checkTarget("", true)).resolves.toMatchObject({ ok: false });
  });

  it("rejects credentials embedded in the URL", async () => {
    await expect(checkTarget("http://user:pass@example.com/hook", true)).resolves.toMatchObject({
      ok: false,
    });
  });

  it("allows private targets when the operator permits them", async () => {
    await expect(checkTarget("http://127.0.0.1:4242/hook", true)).resolves.toEqual({ ok: true });
    await expect(checkTarget("http://localhost:4242/hook", true)).resolves.toEqual({ ok: true });
  });

  it("blocks private targets in hardened mode", async () => {
    for (const url of [
      "http://127.0.0.1:4242/hook",
      "http://localhost/hook",
      "http://10.1.2.3/hook",
      "http://192.168.0.5/hook",
      "http://169.254.169.254/latest/meta-data/",
      "http://[::1]:8080/hook",
      "http://service.internal/hook",
      "http://printer.local/hook",
    ]) {
      const result = await checkTarget(url, false);
      expect(result.ok, url).toBe(false);
      expect(result.reason, url).toBeTruthy();
    }
  });

  it("blocks a hostname that resolves into a private range", async () => {
    // localtest.me and similar wildcard hosts resolve to 127.0.0.1; the guard
    // must look past the name to the resolved address. Falling back to the
    // literal keeps this test hermetic when DNS is unavailable.
    const result = await checkTarget("http://127.0.0.1.nip.io/hook", false);
    expect(result.ok).toBe(false);
  });
});
