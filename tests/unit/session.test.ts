import { describe, expect, it } from "vitest";
import {
  createSessionValue,
  readCookie,
  sessionSecretFrom,
  timingSafeEqualString,
  verifySessionValue,
} from "@/lib/session";

const SECRET = "unit-test-secret-value";
const USER = "usr_test000001";

describe("session cookies", () => {
  it("round-trips a freshly issued session", async () => {
    const value = await createSessionValue(SECRET, USER);
    await expect(verifySessionValue(value, SECRET)).resolves.toMatchObject({ valid: true });
  });

  it("rejects a session signed with a different secret", async () => {
    const value = await createSessionValue(SECRET, USER);
    await expect(verifySessionValue(value, "another-secret")).resolves.toEqual({ valid: false });
  });

  it("carries the user id and returns it on verification", async () => {
    const value = await createSessionValue(SECRET, USER);
    expect(value.startsWith(`v2.${USER}.`)).toBe(true);
    await expect(verifySessionValue(value, SECRET)).resolves.toMatchObject({
      valid: true,
      userId: USER,
    });
  });

  it("rejects a tampered expiry even though the format still parses", async () => {
    const value = await createSessionValue(SECRET, USER);
    const [, userId, expiry, signature] = value.split(".") as [string, string, string, string];
    const forged = `v2.${userId}.${Number(expiry) + 86_400}.${signature}`;
    await expect(verifySessionValue(forged, SECRET)).resolves.toEqual({ valid: false });
  });

  it("rejects a session whose user id has been swapped for someone else's", async () => {
    // The id is inside the signed payload, so it cannot be edited in transit.
    const value = await createSessionValue(SECRET, USER);
    const [, , expiry, signature] = value.split(".") as [string, string, string, string];
    const forged = `v2.usr_someoneelse.${expiry}.${signature}`;
    await expect(verifySessionValue(forged, SECRET)).resolves.toEqual({ valid: false });
  });

  it("still accepts a session issued by Hookwell 1.0", async () => {
    // Upgrading must not sign everybody out mid-session.
    const nowSeconds = Math.floor(Date.now() / 1000);
    const payload = `v1.${nowSeconds + 3600}`;
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(SECRET),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const signature = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(payload));
    const b64 = Buffer.from(signature).toString("base64url");

    await expect(verifySessionValue(`${payload}.${b64}`, SECRET)).resolves.toMatchObject({
      valid: true,
      legacy: true,
    });
  });

  it("rejects an expired session", async () => {
    const now = 1_700_000_000;
    const value = await createSessionValue(SECRET, USER, 60, now);
    await expect(verifySessionValue(value, SECRET, now + 61)).resolves.toEqual({ valid: false });
    await expect(verifySessionValue(value, SECRET, now + 30)).resolves.toMatchObject({
      valid: true,
    });
  });

  it("rejects malformed and missing values without throwing", async () => {
    for (const bad of ["", "garbage", "v1.abc.def", "v3.u.123.sig", "a.b.c.d.e", undefined, null]) {
      await expect(verifySessionValue(bad, SECRET)).resolves.toEqual({ valid: false });
    }
  });

  it("derives a distinct signing key per admin token", () => {
    expect(sessionSecretFrom("token-a")).not.toBe(sessionSecretFrom("token-b"));
    expect(sessionSecretFrom("token-a", "explicit")).toBe("explicit");
  });

  it("compares strings without short-circuiting on the first difference", () => {
    expect(timingSafeEqualString("abcdef", "abcdef")).toBe(true);
    expect(timingSafeEqualString("abcdef", "abcdeg")).toBe(false);
    expect(timingSafeEqualString("abc", "abcdef")).toBe(false);
    expect(timingSafeEqualString("", "")).toBe(true);
  });

  it("reads a named cookie out of a raw header", () => {
    const header = "other=1; hw_session=v1.123.sig; trailing=2";
    expect(readCookie(header, "hw_session")).toBe("v1.123.sig");
    expect(readCookie(header, "missing")).toBeUndefined();
    expect(readCookie(null, "hw_session")).toBeUndefined();
  });
});
