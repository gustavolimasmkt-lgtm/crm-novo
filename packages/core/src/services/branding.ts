import { auditLog, type Database, organizationLogos, organizations } from "@crm/db";
import { eq } from "drizzle-orm";
import type { Actor } from "../auth/permissions.js";
import { AppError } from "./errors.js";

/** Logo até 1 MB (o navegador já reduz para 512 px antes de enviar). */
export const MAX_LOGO_BYTES = 1024 * 1024;

type ActorU = Actor & { userId: string };

/** Nome e logo da empresa: só o administrador dela (ou o Master). */
function requireAdmin(actor: Actor) {
  if (!actor.isMaster && actor.role !== "admin")
    throw new AppError("forbidden", "Só o administrador muda o nome e o logo da empresa.");
}

/** Descobre o tipo pela assinatura do arquivo (não confia no que o navegador diz). */
export function imageMime(data: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (
    data.length > 8 &&
    data.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return "image/png";
  if (data.length > 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return "image/jpeg";
  if (
    data.length > 12 &&
    data.subarray(0, 4).toString("ascii") === "RIFF" &&
    data.subarray(8, 12).toString("ascii") === "WEBP"
  )
    return "image/webp";
  return null;
}

export async function renameOrganization(db: Database, actor: ActorU, organizationId: string, raw: string) {
  requireAdmin(actor);
  const name = raw.trim().replace(/\s+/g, " ");
  if (name.length < 2) throw new AppError("validation", "Informe o nome da empresa.");
  if (name.length > 80) throw new AppError("validation", "Nome longo demais (até 80 letras).");
  const [org] = await db
    .update(organizations)
    .set({ name, updatedAt: new Date() })
    .where(eq(organizations.id, organizationId))
    .returning({ id: organizations.id });
  if (!org) throw new AppError("not_found", "Empresa não encontrada.");
  await db.insert(auditLog).values({
    organizationId,
    actorId: actor.userId,
    action: "organization.renamed",
    data: { name },
  });
}

export async function setOrganizationLogo(db: Database, actor: ActorU, organizationId: string, data: Buffer) {
  requireAdmin(actor);
  if (!data.length) throw new AppError("validation", "Escolha a imagem do logo.");
  if (data.length > MAX_LOGO_BYTES) throw new AppError("validation", "Imagem grande demais (até 1 MB).");
  const mime = imageMime(data);
  if (!mime) throw new AppError("validation", "Use uma imagem PNG, JPG ou WebP.");
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx
      .insert(organizationLogos)
      .values({ organizationId, mime, data, updatedAt: now })
      .onConflictDoUpdate({ target: organizationLogos.organizationId, set: { mime, data, updatedAt: now } });
    await tx.update(organizations).set({ logoUpdatedAt: now }).where(eq(organizations.id, organizationId));
  });
  return now.getTime();
}

export async function removeOrganizationLogo(db: Database, actor: ActorU, organizationId: string) {
  requireAdmin(actor);
  await db.delete(organizationLogos).where(eq(organizationLogos.organizationId, organizationId));
  await db.update(organizations).set({ logoUpdatedAt: null }).where(eq(organizations.id, organizationId));
}

/** Logo para mostrar (público: é a marca da empresa, aparece no ícone do app). */
export async function getOrganizationLogo(db: Database, organizationId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(organizationId)) return null;
  const row = await db.query.organizationLogos.findFirst({
    where: eq(organizationLogos.organizationId, organizationId),
  });
  return row ? { mime: row.mime, data: Buffer.from(row.data), updatedAt: row.updatedAt } : null;
}
