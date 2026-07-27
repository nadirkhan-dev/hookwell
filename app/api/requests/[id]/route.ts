import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { publish } from "@/lib/events";
import { errorJson, json } from "@/lib/http";
import { deleteRequest, getRequest } from "@/lib/repo";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** Full forensic detail for one captured request (FR-I2). */
export async function GET(_request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.get", async () => {
    const found = getRequest((await params).id);
    return found ? json({ request: found }) : errorJson("request_not_found", 404);
  });
}

export async function DELETE(_request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.delete", async () => {
    const deleted = deleteRequest((await params).id);
    if (!deleted) return errorJson("request_not_found", 404);

    publish({ type: "request.deleted", endpointId: deleted.endpointId, id: deleted.id });
    return new Response(null, { status: 204 });
  });
}
