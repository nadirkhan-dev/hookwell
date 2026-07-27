import type { NextRequest } from "next/server";
import { handle } from "@/lib/api";
import { publish } from "@/lib/events";
import { errorJson, json } from "@/lib/http";
import { clearEndpointRequests, getEndpoint, listRequests } from "@/lib/repo";
import { historyQuerySchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ id: string }>;
}

/** Filtered, cursor-paginated history (FR-I1). */
export async function GET(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.list", async () => {
    const { id } = await params;
    if (!getEndpoint(id)) return errorJson("endpoint_not_found", 404);

    const raw = Object.fromEntries(request.nextUrl.searchParams);
    const query = historyQuerySchema.parse(raw);

    return json(listRequests(id, query));
  });
}

/** Clear an endpoint's history without deleting the endpoint (FR-I4). */
export async function DELETE(_request: NextRequest, { params }: Context): Promise<Response> {
  return handle("requests.clear", async () => {
    const { id } = await params;
    if (!getEndpoint(id)) return errorJson("endpoint_not_found", 404);

    clearEndpointRequests(id);
    publish({ type: "endpoint.cleared", endpointId: id });
    return new Response(null, { status: 204 });
  });
}
