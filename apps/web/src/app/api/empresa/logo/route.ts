import { AppError, removeOrganizationLogo, setOrganizationLogo } from "@crm/core";
import { getDb } from "@crm/db";
import { withOrg } from "@/lib/api";

export const dynamic = "force-dynamic";

/** Troca o logo da empresa (imagem já reduzida no navegador). */
export const POST = withOrg(async (req, ctx) => {
  const f = (await req.formData()).get("file");
  if (!f || typeof f === "string") throw new AppError("validation", "Escolha a imagem do logo.");
  const version = await setOrganizationLogo(
    getDb(),
    ctx.actor,
    ctx.organizationId,
    Buffer.from(await f.arrayBuffer()),
  );
  return Response.json({ version });
});

export const DELETE = withOrg(async (_req, ctx) => {
  await removeOrganizationLogo(getDb(), ctx.actor, ctx.organizationId);
  return Response.json({ ok: true });
});
