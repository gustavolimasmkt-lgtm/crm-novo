import { mergeTags } from "@crm/core";
import { getDb } from "@crm/db";
import { withOrg } from "@/lib/api";

export const dynamic = "force-dynamic";

export const POST = withOrg(async (req, ctx) => {
  const b = (await req.json().catch(() => ({}))) as { fromIds?: unknown; intoId?: unknown };
  const fromIds = Array.isArray(b.fromIds) ? b.fromIds.map(String).slice(0, 500) : [];
  return Response.json(
    await mergeTags(getDb(), ctx.actor, ctx.organizationId, fromIds, String(b.intoId ?? "")),
  );
});
