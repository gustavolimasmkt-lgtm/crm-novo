import { renameOrganization } from "@crm/core";
import { getDb } from "@crm/db";
import { withOrg } from "@/lib/api";

export const dynamic = "force-dynamic";

/** Muda o nome da empresa (só administrador). */
export const POST = withOrg(async (req, ctx) => {
  const b = (await req.json().catch(() => ({}))) as { name?: unknown };
  await renameOrganization(getDb(), ctx.actor, ctx.organizationId, String(b.name ?? ""));
  return Response.json({ ok: true });
});
