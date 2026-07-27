import { describe, expect, it } from "vitest";
import {
  ROLES,
  atLeast,
  can,
  canAssignRole,
  effectiveRole,
  isRole,
  outranks,
  permissionsFor,
} from "@/lib/rbac";
import {
  hashPassword,
  needsRehash,
  validatePasswordStrength,
  verifyPassword,
} from "@/lib/password";
import { API_SCOPES, narrowScopesToRole, prefixOf } from "@/lib/apikeys";

describe("roles and permissions", () => {
  it("gives every role the ability to read", () => {
    for (const role of ROLES) {
      expect(can(role, "endpoint:read"), role).toBe(true);
      expect(can(role, "request:read"), role).toBe(true);
      expect(can(role, "analytics:read"), role).toBe(true);
    }
  });

  it("keeps viewers read-only", () => {
    for (const permission of [
      "endpoint:write",
      "endpoint:delete",
      "request:write",
      "project:write",
      "member:write",
      "apikey:write",
      "alert:write",
      "org:write",
      "org:delete",
    ] as const) {
      expect(can("viewer", permission), permission).toBe(false);
    }
  });

  it("lets developers work but not manage the team", () => {
    expect(can("developer", "endpoint:write")).toBe(true);
    expect(can("developer", "request:write")).toBe(true);
    expect(can("developer", "apikey:write")).toBe(true);

    expect(can("developer", "member:write")).toBe(false);
    expect(can("developer", "project:delete")).toBe(false);
    expect(can("developer", "org:write")).toBe(false);
  });

  it("lets admins manage the team but not delete the organisation", () => {
    expect(can("admin", "member:write")).toBe(true);
    expect(can("admin", "project:delete")).toBe(true);
    expect(can("admin", "org:write")).toBe(true);
    expect(can("admin", "org:delete")).toBe(false);
  });

  it("gives owners everything", () => {
    expect(can("owner", "org:delete")).toBe(true);
    expect(permissionsFor("owner").length).toBeGreaterThan(permissionsFor("admin").length);
  });

  it("nests the roles — each level keeps everything below it", () => {
    for (const permission of permissionsFor("viewer")) {
      expect(can("developer", permission), permission).toBe(true);
    }
    for (const permission of permissionsFor("developer")) {
      expect(can("admin", permission), permission).toBe(true);
    }
    for (const permission of permissionsFor("admin")) {
      expect(can("owner", permission), permission).toBe(true);
    }
  });

  it("stops an admin from creating an owner", () => {
    // Otherwise "admin" is just "owner" with an extra step.
    expect(canAssignRole("admin", "owner")).toBe(false);
    expect(canAssignRole("admin", "admin")).toBe(true);
    expect(canAssignRole("admin", "developer")).toBe(true);

    expect(canAssignRole("owner", "owner")).toBe(true);
    expect(canAssignRole("developer", "viewer")).toBe(false);
    expect(canAssignRole("viewer", "viewer")).toBe(false);
  });

  it("ranks roles by authority", () => {
    expect(outranks("owner", "admin")).toBe(true);
    expect(outranks("admin", "developer")).toBe(true);
    expect(outranks("developer", "viewer")).toBe(true);
    expect(outranks("viewer", "developer")).toBe(false);
    expect(outranks("admin", "admin")).toBe(false);

    expect(atLeast("admin", "developer")).toBe(true);
    expect(atLeast("developer", "admin")).toBe(false);
  });

  it("narrows an organisation role with a project override", () => {
    expect(effectiveRole("admin", "viewer")).toBe("viewer");
    expect(effectiveRole("admin", null)).toBe("admin");
    expect(effectiveRole("viewer", "admin")).toBe("admin");
  });

  it("recognises only real roles", () => {
    expect(isRole("owner")).toBe(true);
    expect(isRole("superuser")).toBe(false);
    expect(isRole(null)).toBe(false);
  });
});

describe("password hashing", () => {
  it("verifies a correct password and rejects a wrong one", async () => {
    const hash = await hashPassword("correct horse battery staple");
    await expect(verifyPassword("correct horse battery staple", hash)).resolves.toBe(true);
    await expect(verifyPassword("Correct horse battery staple", hash)).resolves.toBe(false);
    await expect(verifyPassword("", hash)).resolves.toBe(false);
  });

  it("salts, so identical passwords produce different hashes", async () => {
    const a = await hashPassword("the same password");
    const b = await hashPassword("the same password");
    expect(a).not.toBe(b);
    await expect(verifyPassword("the same password", a)).resolves.toBe(true);
    await expect(verifyPassword("the same password", b)).resolves.toBe(true);
  });

  it("records its parameters so the cost can be raised later", async () => {
    const hash = await hashPassword("parameters please");
    expect(hash.startsWith("scrypt$16384$8$1$64$")).toBe(true);
    expect(hash.split("$")).toHaveLength(7);
  });

  it("treats a missing or corrupted hash as a failed login, never an error", async () => {
    for (const bad of [null, "", "not-a-hash", "scrypt$only$three", "bcrypt$1$2$3$4$5$6"]) {
      await expect(verifyPassword("anything", bad), String(bad)).resolves.toBe(false);
    }
  });

  it("refuses absurd parameters from a tampered row", async () => {
    // A row claiming N=2^30 would be a denial of service against our own login.
    const hostile = "scrypt$1073741824$8$1$64$c2FsdA$aGFzaA";
    await expect(verifyPassword("anything", hostile)).resolves.toBe(false);
  });

  it("normalises unicode so the same typed password always matches", async () => {
    const composed = "café-password-123";
    const decomposed = "cafe\u0301-password-123";
    const hash = await hashPassword(composed);
    await expect(verifyPassword(decomposed, hash)).resolves.toBe(true);
  });

  it("flags hashes weaker than the current policy", async () => {
    expect(needsRehash(await hashPassword("current policy"))).toBe(false);
    expect(needsRehash("scrypt$1024$8$1$64$c2FsdA$aGFzaA")).toBe(true);
    expect(needsRehash("bcrypt$whatever")).toBe(true);
  });
});

describe("password strength", () => {
  it("accepts a reasonable password", () => {
    expect(validatePasswordStrength("a-perfectly-fine-password").ok).toBe(true);
  });

  it("rejects short, common, and degenerate passwords", () => {
    for (const bad of ["short", "password123", "12345678", "aaaaaaaaaaaa", "          "]) {
      expect(validatePasswordStrength(bad).ok, bad).toBe(false);
    }
  });

  it("explains why, so the message can be shown to the person", () => {
    const result = validatePasswordStrength("abc");
    expect(result.ok).toBe(false);
    expect(result.reason).toMatch(/at least 10/);
  });
});

describe("API key format", () => {
  const PREFIX = "AbCdEfGh01";
  const SECRET = "S".repeat(40);
  const VALID = `hw_live_${PREFIX}_${SECRET}`;

  it("recognises a well-formed key", () => {
    expect(prefixOf(VALID)).toBe(PREFIX);
  });

  it("rejects malformed keys", () => {
    for (const bad of [
      "",
      "hw_live_onlythree",
      `hw_test_${PREFIX}_${SECRET}`, // wrong environment
      `xx_live_${PREFIX}_${SECRET}`, // wrong scheme
      `hw_live__${SECRET}`, // no prefix
      `hw_live_${PREFIX}_`, // no secret
      `Bearer ${VALID}`,
      `hw_live_${PREFIX}_${SECRET}extra`, // wrong secret length
    ]) {
      expect(prefixOf(bad), bad).toBeNull();
    }
  });

  it("rejects a key containing characters outside the generated alphabet", () => {
    // base64url produces `-` and `_`; `_` is the delimiter here, so keys were
    // generated in base62 instead. Anything else did not come from createApiKey.
    expect(prefixOf(`hw_live_AbCd-fGh01_${SECRET}`)).toBeNull();
    expect(prefixOf(`hw_live_AbCd_fGh01_${SECRET}`)).toBeNull();
  });

  it("parses every key it generates", async () => {
    // The regression this guards: base64url secrets contained the delimiter, so
    // roughly half of all issued keys silently failed to authenticate.
    const { randomBase62 } = await import("@/lib/ids");
    for (let i = 0; i < 500; i += 1) {
      const key = `hw_live_${randomBase62(10)}_${randomBase62(40)}`;
      expect(prefixOf(key), key).not.toBeNull();
    }
  });
});

describe("API key scopes", () => {
  it("never lets a key exceed its creator's authority", () => {
    const everything = [...API_SCOPES];

    // A viewer can only ever mint a read-only key.
    const viewerScopes = narrowScopesToRole(everything, "viewer");
    expect(viewerScopes).not.toContain("endpoints:write");
    expect(viewerScopes).not.toContain("requests:write");
    expect(viewerScopes).toContain("endpoints:read");

    // A developer may grant writes.
    const developerScopes = narrowScopesToRole(everything, "developer");
    expect(developerScopes).toContain("endpoints:write");
    expect(developerScopes).toContain("requests:write");
  });

  it("gives owners every scope", () => {
    expect(narrowScopesToRole([...API_SCOPES], "owner").sort()).toEqual([...API_SCOPES].sort());
  });

  it("removes duplicates rather than granting a scope twice", () => {
    const scopes = narrowScopesToRole(
      ["endpoints:read", "endpoints:read", "endpoints:read"],
      "owner",
    );
    expect(scopes).toEqual(["endpoints:read"]);
  });
});
