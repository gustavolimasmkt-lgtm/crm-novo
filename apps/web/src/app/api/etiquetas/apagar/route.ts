import { deleteTags } from "@crm/core";
import { getDb } from "@crm/db";
import { withOrg } from "@/lib/api";

export const dynamic = "force-dynamic";

export const POST = withOrg(async (req, ctx) => {
  const b = (await req.json().catch(() => ({}))) as { ids?: unknown };
  const ids = Array.isArray(b.ids) ? b.ids.map(String).slice(0, 500) : [];
  return Response.json(await deleteTags(getDb(), ctx.actor, ctx.organizationId, ids));
});
