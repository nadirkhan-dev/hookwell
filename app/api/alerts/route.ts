import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { createRule, listAlertEvents, listRules } from "@/lib/alerts";
import { json } from "@/lib/http";
import { resolveProjectContext } from "@/lib/project-context";
import { createAlertRuleSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET(request: NextRequest): Promise<Response> {
  return handle("alerts.list", async () => {
    const context = await resolveProjectContext(
      request.nextUrl.searchParams.get("projectId"),
      "alert:read",
      request,
    );

    return json({
      rules: listRules(context.projectId),
      events: listAlertEvents(context.projectId, 50),
    });
  });
}

export async function POST(request: NextRequest): Promise<Response> {
  return handle("alerts.create", async () => {
    const body = createAlertRuleSchema.parse(await readJson(request));
    const context = await resolveProjectContext(body.projectId ?? null, "alert:write", request);

    return json({ rule: createRule({ ...body, projectId: context.projectId }) }, { status: 201 });
  });
}
