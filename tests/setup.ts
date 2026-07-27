import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll } from "vitest";

/**
 * Runs before the test module is imported, so `lib/env` sees this
 * configuration when it parses. Every test file gets a private database
 * directory: Vitest isolates module registries per file, so each file also
 * gets its own SQLite connection.
 */
const directory = mkdtempSync(join(tmpdir(), "hookwell-test-"));

process.env.ADMIN_TOKEN = "test-admin-token-9f3a71c4";
process.env.SESSION_SECRET = "test-session-secret-9f3a71c4";
process.env.HOOKWELL_DB_PATH = join(directory, "test.db");
process.env.MAX_REQUESTS_PER_ENDPOINT = "500";
process.env.MAX_BODY_BYTES = "1048576";
process.env.CAPTURE_RATE_LIMIT = "120";
process.env.FORWARD_ALLOW_PRIVATE = "true";

afterAll(() => {
  rmSync(directory, { recursive: true, force: true });
});
