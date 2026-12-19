import {
  appointments,
  campaignRecipients,
  contacts,
  conversations,
  type Database,
  deals,
  flowRuns,
  messages,
  tasks,
  type whatsappConnections,
} from "@crm/db";
import { and, desc, eq, inArray, like, sql } from "drizzle-orm";
import { type EvolutionApi, jidToPhone, phoneVariants } from "../whatsapp/evolution.js";
import { previewOf, realName } from "../whatsapp/parse.js";

/**
 * Contatos "@lid": o WhatsApp passou a identificar algumas pessoas por um código interno (lid) em vez
 * do número. No histórico importado isso vem sem o número, e o CRM criava um contato novo, sem nome
 * e sem ligação com a negociação de quem já estava no funil. Aqui o lid é ligado ao número.
 */

type Connection = typeof whatsappConnections.$inferSelect;
type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj | undefined => (v && typeof v === "object" ? (v as Obj) : undefined);
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);

/** lid -> jid do número, tirado de uma mensagem crua da Evolution (quando ela manda os dois). */
export function lidPairOf(raw: unknown): [string, string] | null {
  const d = obj(raw);
  const key = obj(d?.key);
  const jid = str(key?.remoteJid);
  if (!jid?.endsWith("@lid")) return null;
  const alt = [key?.remoteJidAlt, key?.senderPn, d?.senderPn]
    .map(str)
    .find((v) => v?.endsWith("@s.whatsapp.net"));
  return alt ? [jid, alt] : null;
}

/** Atualiza a última mensagem da conversa a partir das mensagens que ela tem. */
async function refreshLast(db: Database, conversationId: string) {
  const [last] = await db
    .select({
      type: messages.type,
      body: messages.body,
      sentAt: messages.sentAt,
      direction: messages.direction,
    })
    .from(messages)
    .where(eq(messages.conversationId, conversationId))
    .orderBy(desc(messages.sentAt))
    .limit(1);
  if (!last) return;
  await db
    .update(conversations)
    .set({
      lastMessageAt: last.sentAt,
      lastMessagePreview: previewOf(last.type, last.body),
      lastMessageFromMe: last.direction === "out",
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId));
}

/** Junta o contato `fromId` no `toId`: conversas, mensagens, negociações e o resto passam para `toId`. */
export async function mergeContact(db: Database, fromId: string, toId: string) {
  if (fromId === toId) return;
  const fromConvs = await db.select().from(conversations).where(eq(conversations.contactId, fromId));
  for (const fc of fromConvs) {
    const [tc] = await db
      .select()
      .from(conversations)
      .where(and(eq(conversations.connectionId, fc.connectionId), eq(conversations.contactId, toId)));
    if (!tc) {
      await db
        .update(conversations)
        .set({ contactId: toId, updatedAt: new Date() })
        .where(eq(conversations.id, fc.id));
      continue;
    }
    // Mesma mensagem nas duas (mesmo id do WhatsApp na mesma conexão) não existe: o índice impede.
    await db.update(messages).set({ conversationId: tc.id }).where(eq(messages.conversationId, fc.id));
    await refreshLast(db, tc.id);
    await db.delete(conversations).where(eq(conversations.id, fc.id));
  }
  await db.update(deals).set({ contactId: toId }).where(eq(deals.contactId, fromId));
  await db.update(appointments).set({ contactId: toId }).where(eq(appointments.contactId, fromId));
  await db.update(tasks).set({ contactId: toId }).where(eq(tasks.contactId, fromId));
  // Campanha/fluxo que já tem o outro contato: fica o registro dele.
  await db.execute(sql`
    delete from campaign_recipients r
    where r.contact_id = ${fromId}
      and exists (select 1 from campaign_recipients o where o.campaign_id = r.campaign_id and o.contact_id = ${toId})`);
  await db
    .update(campaignRecipients)
    .set({ contactId: toId })
    .where(eq(campaignRecipients.contactId, fromId));
  await db.execute(sql`
    delete from flow_runs r
    where r.contact_id = ${fromId} and r.status = 'active'
      and exists (select 1 from flow_runs o where o.flow_id = r.flow_id and o.contact_id = ${toId} and o.status = 'active')`);
  await db.update(flowRuns).set({ contactId: toId }).where(eq(flowRuns.contactId, fromId));
  await db.delete(contacts).where(eq(contacts.id, fromId));
}

/**
 * Liga o contato lid ao número. Se já existe contato com esse número, junta os dois (fica o do
 * número, com nome e negociação); senão o próprio contato lid ganha o número.
 */
export async function linkLidToPhone(
  db: Database,
  organizationId: string,
  lidJid: string,
  phoneJid: string,
): Promise<boolean> {
  const phone = jidToPhone(phoneJid);
  if (!phone) return false;
  const lid = await db.query.contacts.findFirst({
    where: and(eq(contacts.organizationId, organizationId), eq(contacts.waJid, lidJid)),
  });
  if (!lid) return false;
  const byJid = await db.query.contacts.findFirst({
    where: and(eq(contacts.organizationId, organizationId), eq(contacts.waJid, phoneJid)),
  });
  const [byPhone] = byJid
    ? [byJid]
    : await db
        .select()
        .from(contacts)
        .where(
          and(eq(contacts.organizationId, organizationId), inArray(contacts.phone, phoneVariants(phone))),
        )
        .limit(1);
  const target = byJid ?? byPhone;
  if (!target) {
    await db
      .update(contacts)
      .set({ waJid: phoneJid, phone, waVerified: true, updatedAt: new Date() })
      .where(eq(contacts.id, lid.id));
    return true;
  }
  const name = realName(lid.pushName);
  if (name && !realName(target.pushName))
    await db
      .update(contacts)
      .set({ pushName: name, updatedAt: new Date() })
      .where(eq(contacts.id, target.id));
  await mergeContact(db, lid.id, target.id);
  return true;
}

export type RelinkResult = { lids: number; linked: number; named: number; pending: number };

/**
 * Passa por todos os contatos lid da empresa e tenta ligar cada um ao número, usando:
 * o par lid/número que já veio em alguma mensagem, os contatos da Evolution e a checagem de
 * números (a Evolution devolve o lid de cada número quando sabe). Quem não der para ligar ao
 * menos ganha o nome do WhatsApp no lugar do código.
 */
export async function relinkLidContacts(
  db: Database,
  evo: EvolutionApi,
  organizationId: string,
  connection: Connection,
  opts: { known?: Map<string, string>; sources?: string[] } = {},
): Promise<RelinkResult> {
  const lidContacts = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.organizationId, organizationId), like(contacts.waJid, "%@lid")));
  const result: RelinkResult = { lids: lidContacts.length, linked: 0, named: 0, pending: 0 };
  if (!lidContacts.length) return result;

  const map = new Map(opts.known ?? []);
  const names = new Map<string, string>();

  // 1. Par lid/número que já está nas mensagens gravadas.
  const raws = await db.execute<{ raw: unknown }>(sql`
    select m.raw from messages m
    join conversations cv on cv.id = m.conversation_id
    join contacts ct on ct.id = cv.contact_id
    where ct.organization_id = ${organizationId} and ct.wa_jid like '%@lid'
      and (m.raw->'key' ? 'remoteJidAlt' or m.raw->'key' ? 'senderPn' or m.raw ? 'senderPn')`);
  for (const r of raws) {
    const pair = lidPairOf(r.raw);
    if (pair && !map.has(pair[0])) map.set(pair[0], pair[1]);
  }

  // 2. Contatos da Evolution (nome e, às vezes, o número por trás do lid).
  for (const src of opts.sources ?? [connection.instanceName]) {
    const list = await evo.findContacts(src).catch(() => []);
    for (const c of list) {
      if (!c.jid.endsWith("@lid")) continue;
      if (c.phoneJid && !map.has(c.jid)) map.set(c.jid, c.phoneJid);
      const name = realName(c.pushName);
      if (name && !names.has(c.jid)) names.set(c.jid, name);
    }
  }

  // 3. Checagem dos números de quem ficou sem conversa nesta conexão: a Evolution devolve o lid.
  const wanted = new Set(lidContacts.map((c) => c.waJid).filter((j) => !map.has(j)));
  if (wanted.size) {
    const orphans = await db.execute<{ phone: string }>(sql`
      select ct.phone from contacts ct
      where ct.organization_id = ${organizationId} and ct.phone is not null
        and ct.wa_jid like '%@s.whatsapp.net'
        and not exists (select 1 from conversations cv where cv.contact_id = ct.id and cv.connection_id = ${connection.id})
      order by ct.updated_at desc
      limit 3000`);
    const phones = orphans.map((o) => o.phone);
    for (let i = 0; i < phones.length && wanted.size; i += 50) {
      const batch = phones.slice(i, i + 50);
      const res = await evo.checkNumbers(connection.instanceName, batch).catch(() => []);
      for (const r of res) {
        if (!r.lid || !wanted.has(r.lid)) continue;
        const digits = r.number.replace(/\D/g, "");
        map.set(r.lid, r.jid?.endsWith("@s.whatsapp.net") ? r.jid : `${digits}@s.whatsapp.net`);
        wanted.delete(r.lid);
      }
    }
  }

  // 4. Sem o número pela Evolution: o mesmo cliente que perdeu a conversa (contato com número e sem
  // conversa nesta conexão) é reconhecido pela mensagem que criou o contato (mesmo horário) ou
  // pelo nome do WhatsApp. Só liga quando há um candidato de cada lado.
  const pending = lidContacts.filter((c) => !map.has(c.waJid));
  if (pending.length) {
    for (const [lidJid, phoneJid] of await matchOrphans(db, organizationId, connection.id, names))
      if (!map.has(lidJid)) map.set(lidJid, phoneJid);
  }

  for (const c of lidContacts) {
    const phoneJid = map.get(c.waJid);
    if (phoneJid && (await linkLidToPhone(db, organizationId, c.waJid, phoneJid))) {
      result.linked++;
      continue;
    }
    const name = names.get(c.waJid);
    if (name && !realName(c.pushName)) {
      await db.update(contacts).set({ pushName: name, updatedAt: new Date() }).where(eq(contacts.id, c.id));
      result.named++;
    }
    result.pending++;
  }
  return result;
}

/**
 * Pares lid -> número entre contatos lid e contatos com número que ficaram sem conversa nesta
 * conexão. Horário: o contato com número nasce da primeira mensagem do cliente, então uma
 * mensagem recebida no contato lid até 2 min antes/depois da criação dele é o mesmo cliente.
 * Nome: o mesmo nome do WhatsApp, quando só um contato de cada lado tem esse nome.
 */
async function matchOrphans(
  db: Database,
  organizationId: string,
  connectionId: string,
  evolutionNames: Map<string, string>,
): Promise<Map<string, string>> {
  const norm = (v: string | null | undefined) => {
    const n = realName(v ?? null);
    return n ? n.toLowerCase().replace(/\s+/g, " ").trim() : null;
  };
  const orphans = await db.execute<{
    id: string;
    wa_jid: string;
    name: string | null;
    push_name: string | null;
  }>(sql`
    select ct.id, ct.wa_jid, ct.name, ct.push_name from contacts ct
    where ct.organization_id = ${organizationId} and ct.wa_jid like '%@s.whatsapp.net'
      and not exists (select 1 from conversations cv where cv.contact_id = ct.id and cv.connection_id = ${connectionId})`);
  const lids = await db.execute<{ id: string; wa_jid: string; push_name: string | null }>(sql`
    select ct.id, ct.wa_jid, ct.push_name from contacts ct
    where ct.organization_id = ${organizationId} and ct.wa_jid like '%@lid'`);
  if (!orphans.length || !lids.length) return new Map();
  const timePairs = await db.execute<{ phone_id: string; lid_id: string }>(sql`
    select distinct o.id as phone_id, cv.contact_id as lid_id
    from contacts o
    join messages m on m.organization_id = ${organizationId} and m.direction = 'in'
      and m.sent_at between o.created_at - interval '120 seconds' and o.created_at + interval '120 seconds'
    join conversations cv on cv.id = m.conversation_id
    join contacts l on l.id = cv.contact_id and l.wa_jid like '%@lid'
    where o.organization_id = ${organizationId} and o.wa_jid like '%@s.whatsapp.net'
      and not exists (select 1 from conversations c2 where c2.contact_id = o.id and c2.connection_id = ${connectionId})`);

  const orphanById = new Map(orphans.map((o) => [o.id, o]));
  const lidById = new Map(lids.map((l) => [l.id, l]));
  const lidName = (l: { wa_jid: string; push_name: string | null }) =>
    norm(l.push_name) ?? norm(evolutionNames.get(l.wa_jid));
  const orphanName = (o: { name: string | null; push_name: string | null }) =>
    norm(o.push_name) ?? norm(o.name);

  // Candidatos por lid: pelo horário e pelo nome.
  const cands = new Map<string, Set<string>>();
  const add = (lidId: string, phoneId: string) => {
    const set = cands.get(lidId) ?? new Set<string>();
    set.add(phoneId);
    cands.set(lidId, set);
  };
  for (const p of timePairs) add(p.lid_id, p.phone_id);
  const orphansByName = new Map<string, string[]>();
  for (const o of orphans) {
    const n = orphanName(o);
    if (n) orphansByName.set(n, [...(orphansByName.get(n) ?? []), o.id]);
  }
  const lidsByName = new Map<string, string[]>();
  for (const l of lids) {
    const n = lidName(l);
    if (n) lidsByName.set(n, [...(lidsByName.get(n) ?? []), l.id]);
  }
  for (const [n, ls] of lidsByName) {
    const os = orphansByName.get(n);
    if (ls.length === 1 && os?.length === 1) add(ls[0] as string, os[0] as string);
  }

  // Fica só o que é um para um; com mais de um candidato, vale o que bate horário e nome.
  const out = new Map<string, string>();
  const usedPhones = new Map<string, number>();
  const choice = new Map<string, string>();
  for (const [lidId, set] of cands) {
    const l = lidById.get(lidId);
    if (!l) continue;
    let ids = [...set];
    if (ids.length > 1) {
      const n = lidName(l);
      ids = ids.filter((id) => {
        const o = orphanById.get(id);
        return n !== null && o !== undefined && orphanName(o) === n;
      });
    }
    if (ids.length !== 1) continue;
    const phoneId = ids[0] as string;
    choice.set(lidId, phoneId);
    usedPhones.set(phoneId, (usedPhones.get(phoneId) ?? 0) + 1);
  }
  for (const [lidId, phoneId] of choice) {
    if (usedPhones.get(phoneId) !== 1) continue;
    const l = lidById.get(lidId);
    const o = orphanById.get(phoneId);
    if (l && o) out.set(l.wa_jid, o.wa_jid);
  }
  return out;
}
