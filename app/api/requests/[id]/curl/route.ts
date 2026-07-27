import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { toCurl } from "@/lib/curl";
import { errorJson, json } from "@/lib/http";
import { getRequest } from "@/lib/repo";

/** Reproduce a captured request as a runnable curl command (FR-I3). */

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.curl", async () => {
    const found = getRequest((await params).id);
    if (!found) return errorJson("request_not_found", 404);

    // Default the target to this instance so the command is runnable as-is;
    // the caller can override it to point at their own handler.
    const baseUrl = request.nextUrl.searchParams.get("baseUrl") ?? request.nextUrl.origin;
    return json({ curl: toCurl(found, { baseUrl }) });
  });
}
