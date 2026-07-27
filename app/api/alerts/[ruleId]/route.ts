import type { NextRequest } from "next/server";
import { handle, readJson } from "@/lib/api";
import { deleteRule, getRule, updateRule } from "@/lib/alerts";
import { requireProjectPermission } from "@/lib/authz";
import { errorJson, json } from "@/lib/http";
import { updateAlertRuleSchema } from "@/lib/validation";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ ruleId: string }>;
}

export async function PATCH(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("alerts.update", async () => {
    const { ruleId } = await params;
    const rule = getRule(ruleId);
    if (!rule) return errorJson("rule_not_found", 404);

    await requireProjectPermission(rule.projectId, "alert:write", request);
    const patch = updateAlertRuleSchema.parse(await readJson(request));

    return json({ rule: updateRule(ruleId, patch) });
  });
}

export async function DELETE(request: NextRequest, { params }: Context): Promise<Response> {
  return handle("alerts.delete", async () => {
    const { ruleId } = await params;
    const rule = getRule(ruleId);
    if (!rule) return errorJson("rule_not_found", 404);

    await requireProjectPermission(rule.projectId, "alert:write", request);
    deleteRule(ruleId);
    return new Response(null, { status: 204 });
  });
}
