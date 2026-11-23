import { campaigns, type Database, flows, tags } from "@crm/db";
import { and, eq, inArray, sql } from "drizzle-orm";
import { type Actor, can } from "../auth/permissions.js";
import { AppError } from "./errors.js";

/** Coluna qualificada: dentro das subconsultas "id" sozinho viraria o id de outra tabela. */
const TAG_ID = sql.raw('"tags"."id"');

function requireManage(actor: Actor) {
  if (!can(actor, "settings.manage"))
    throw new AppError("forbidden", "Só administradores e gestores organizam as etiquetas.");
}

export type TagUsage = {
  id: string;
  name: string;
  color: string;
  kind: "organize" | "dispatch";
  createdAt: Date;
  /** Negociações com a etiqueta (todas e só as abertas). */
  deals: number;
  openDeals: number;
  /** Fluxos que começam quando a negociação ganha esta etiqueta. */
  flows: { id: string; name: string; active: boolean }[];
  /** Campanhas em andamento que usam a etiqueta no público. */
  campaigns: number;
};

/** Etiquetas e listas de disparo com quanto cada uma é usada (tela Etiquetas). */
export async function listTagsWithUsage(db: Database, organizationId: string): Promise<TagUsage[]> {
  const rows = await db
    .select({
      id: tags.id,
      name: tags.name,
      color: tags.color,
      kind: tags.kind,
      createdAt: tags.createdAt,
      deals: sql<number>`(select count(*)::int from deal_tags dt where dt.tag_id = ${TAG_ID})`,
      openDeals: sql<number>`(select count(*)::int from deal_tags dt join deals d on d.id = dt.deal_id
        where dt.tag_id = ${TAG_ID} and d.closed_at is null)`,
    })
    .from(tags)
    .where(eq(tags.organizationId, organizationId))
    .orderBy(tags.name);
  const flowRows = await db
    .select({ id: flows.id, name: flows.name, active: flows.active, tagId: flows.triggerTagId })
    .from(flows)
    .where(and(eq(flows.organizationId, organizationId), eq(flows.trigger, "tag_added")));
  const running = await db
    .select({ filter: campaigns.filter })
    .from(campaigns)
    .where(
      and(eq(campaigns.organizationId, organizationId), inArray(campaigns.status, ["running", "paused"])),
    );
  return rows.map((t) => ({
    ...t,
    deals: Number(t.deals),
    openDeals: Number(t.openDeals),
    flows: flowRows.filter((f) => f.tagId === t.id).map(({ tagId: _, ...f }) => f),
    campaigns: running.filter((c) => c.filter.tagIds?.includes(t.id)).length,
  }));
}

async function ownTags(db: Database, organizationId: string, ids: string[]) {
  const uniq = [...new Set(ids)].filter((id) => /^[0-9a-f-]{36}$/i.test(id));
  if (!uniq.length) return [];
  return db
    .select()
    .from(tags)
    .where(and(eq(tags.organizationId, organizationId), inArray(tags.id, uniq)));
}

/** Troca a etiqueta no público das campanhas (ou tira, quando `to` é null). */
async function replaceInCampaigns(db: Database, organizationId: string, from: string[], to: string | null) {
  const rows = await db
    .select({ id: campaigns.id, filter: campaigns.filter })
    .from(campaigns)
    .where(eq(campaigns.organizationId, organizationId));
  for (const c of rows) {
    const ids = c.filter.tagIds ?? [];
    if (!ids.some((id) => from.includes(id))) continue;
    const next = [...new Set(ids.map((id) => (from.includes(id) ? to : id)).filter(Boolean))] as string[];
    await db
      .update(campaigns)
      .set({ filter: { ...c.filter, tagIds: next } })
      .where(eq(campaigns.id, c.id));
  }
}

/**
 * Junta etiquetas: as negociações de `fromIds` passam a ter `intoId`, os fluxos e campanhas que usavam
 * as antigas passam a usar a nova, e as antigas são apagadas. Para limpar nomes repetidos ("Feirao",
 * "FEIRÃO", "feirão 2").
 */
export async function mergeTags(
  db: Database,
  actor: Actor,
  organizationId: string,
  fromIds: string[],
  intoId: string,
) {
  requireManage(actor);
  const from = (await ownTags(db, organizationId, fromIds)).filter((t) => t.id !== intoId);
  const [into] = await ownTags(db, organizationId, [intoId]);
  if (!into) throw new AppError("not_found", "Escolha a etiqueta que vai ficar.");
  if (!from.length) throw new AppError("validation", "Escolha pelo menos uma etiqueta para juntar.");
  const ids = from.map((t) => t.id);
  let moved = 0;
  await db.transaction(async (tx) => {
    const r = await tx.execute(sql`
      insert into deal_tags (deal_id, tag_id)
      select distinct dt.deal_id, ${into.id}::uuid from deal_tags dt
      where dt.tag_id in ${ids}
      on conflict do nothing`);
    moved = Number((r as unknown as { count?: number }).count ?? 0);
    await tx.update(flows).set({ triggerTagId: into.id }).where(inArray(flows.triggerTagId, ids));
    await replaceInCampaigns(tx as unknown as Database, organizationId, ids, into.id);
    await tx.delete(tags).where(inArray(tags.id, ids));
  });
  return { merged: from.length, moved };
}

/**
 * Apaga etiquetas (tira das negociações e do público das campanhas). Fluxo que começava por uma delas
 * fica sem gatilho e é desligado, para não ficar ligado sem disparar.
 */
export async function deleteTags(db: Database, actor: Actor, organizationId: string, ids: string[]) {
  requireManage(actor);
  const found = await ownTags(db, organizationId, ids);
  if (!found.length) return { deleted: 0, flowsOff: 0 };
  const tagIds = found.map((t) => t.id);
  let flowsOff = 0;
  await db.transaction(async (tx) => {
    const off = await tx
      .update(flows)
      .set({ active: false, triggerTagId: null })
      .where(inArray(flows.triggerTagId, tagIds))
      .returning({ id: flows.id });
    flowsOff = off.length;
    await replaceInCampaigns(tx as unknown as Database, organizationId, tagIds, null);
    await tx.delete(tags).where(inArray(tags.id, tagIds));
  });
  return { deleted: tagIds.length, flowsOff };
}
