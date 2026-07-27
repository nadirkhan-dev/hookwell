import { SCHEMA_VERSION, getDb } from "@/lib/db";
import { errorJson, json } from "@/lib/http";
import { errorMessage, log } from "@/lib/log";

/** Liveness + readiness probe (FR-O1). Unauthenticated so orchestrators can use it. */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const startedAt = Date.now();

export function GET(): Response {
  try {
    // Touch the database: a process that cannot read its own store is not ready.
    getDb().prepare("SELECT 1").get();
    return json({
      ok: true,
      version: "2.0.0",
      schemaVersion: SCHEMA_VERSION,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
    });
  } catch (error) {
    log.error("health check failed", { error: errorMessage(error) });
    return errorJson("unhealthy", 503);
  }
}
