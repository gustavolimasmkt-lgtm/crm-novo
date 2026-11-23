import { AppError, can, listTagsWithUsage, saveTag } from "@crm/core";
import { getDb } from "@crm/db";
import { withOrg } from "@/lib/api";

export const dynamic = "force-dynamic";

/** Etiquetas e listas de disparo com o uso de cada uma. */
export const GET = withOrg(async (_req, ctx) => {
  if (!can(ctx.actor, "settings.manage")) throw new AppError("forbidden", "Sem permissão.");
  return Response.json(await listTagsWithUsage(getDb(), ctx.organizationId), {
    headers: { "cache-control": "no-store" },
  });
});

/** Cria ou edita (com id) uma etiqueta: nome, cor e tipo. */
export const POST = withOrg(async (req, ctx) => {
  const b = (await req.json().catch(() => ({}))) as {
    id?: string;
    name?: string;
    color?: string;
    kind?: string;
  };
  await saveTag(getDb(), ctx.actor, ctx.organizationId, {
    id: b.id || undefined,
    name: String(b.name ?? ""),
    color: b.color,
    kind: b.kind,
  });
  return Response.json({ ok: true });
});
