import {
  appSettings,
  contacts,
  conversations,
  type Database,
  deals,
  memberships,
  notificationOutbox,
  organizations,
  users,
  whatsappConnections,
} from "@crm/db";
import { and, asc, eq, isNotNull, isNull, lt, or, sql } from "drizzle-orm";
import { todaySP } from "./crm.js";

/**
 * Resumo da manhã no WhatsApp de cada pessoa da equipe (segunda a sábado, a partir das 8h de
 * Brasília): os follow ups do dia e os clientes esperando resposta. Só vai para quem tem celular
 * cadastrado em Conta e tem algo para fazer. Uma vez por dia por empresa.
 */

const MAX_LINES = 8;
const START_HOUR = 8;
const END_HOUR = 11;

function spParts(now: Date) {
  const f = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Sao_Paulo",
    hour: "numeric",
    hourCycle: "h23",
    weekday: "short",
  }).formatToParts(now);
  return {
    hour: Number(f.find((p) => p.type === "hour")?.value ?? 0),
    weekday: f.find((p) => p.type === "weekday")?.value ?? "",
  };
}

const br = (iso: string) => iso.split("-").reverse().slice(0, 2).join("/");

function ago(from: Date, now: Date) {
  const h = Math.floor((now.getTime() - from.getTime()) / 3_600_000);
  if (h < 1) return "há menos de 1 h";
  if (h < 24) return `há ${h} h`;
  const d = Math.floor(h / 24);
  return `há ${d} dia${d > 1 ? "s" : ""}`;
}

function section(title: string, lines: string[]) {
  if (!lines.length) return null;
  const shown = lines.slice(0, MAX_LINES).map((l) => `- ${l}`);
  if (lines.length > MAX_LINES) shown.push(`- e mais ${lines.length - MAX_LINES}`);
  return `*${title} (${lines.length})*\n${shown.join("\n")}`;
}

/** Monta o resumo de uma pessoa. null quando não há nada para fazer. */
export async function buildDigest(
  db: Database,
  organizationId: string,
  user: { id: string; name: string },
  baseUrl: string,
  now = new Date(),
) {
  const today = todaySP(now);
  const follow = await db
    .select({
      title: deals.title,
      interest: deals.interest,
      on: deals.followUpOn,
      daily: deals.followUpDaily,
    })
    .from(deals)
    .where(
      and(
        eq(deals.organizationId, organizationId),
        eq(deals.assignedUserId, user.id),
        isNull(deals.closedAt),
        or(eq(deals.followUpDaily, true), sql`${deals.followUpOn} <= ${today}`),
      ),
    )
    .orderBy(sql`${deals.followUpOn} asc nulls last`, asc(deals.title));
  const waiting = await db
    .select({
      name: contacts.name,
      pushName: contacts.pushName,
      phone: contacts.phone,
      at: conversations.lastMessageAt,
    })
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .where(
      and(
        eq(conversations.organizationId, organizationId),
        eq(conversations.assignedUserId, user.id),
        eq(conversations.status, "open"),
        eq(conversations.lastMessageFromMe, false),
        isNotNull(conversations.lastMessageAt),
        lt(conversations.lastMessageAt, new Date(now.getTime() - 30 * 60_000)),
      ),
    )
    .orderBy(asc(conversations.lastMessageAt));

  const followLines = follow.map((d) => {
    const when = d.daily ? "diário" : d.on && d.on < today ? `atrasado desde ${br(d.on)}` : "hoje";
    return `${d.title}${d.interest ? ` · ${d.interest}` : ""} (${when})`;
  });
  const waitingLines = waiting.map(
    (w) => `${w.name ?? w.pushName ?? w.phone ?? "Cliente"} · ${ago(w.at as Date, now)}`,
  );
  const parts = [
    section("Follow up de hoje", followLines),
    section("Esperando sua resposta", waitingLines),
  ].filter(Boolean);
  if (!parts.length) return null;
  const first = user.name.split(" ")[0] ?? user.name;
  return `Bom dia, ${first}. Seu dia no CRM:\n\n${parts.join("\n\n")}\n\nAbrir: ${baseUrl.replace(/\/$/, "")}/crm`;
}

/** Timer: manda o resumo da manhã de cada empresa uma vez por dia. Devolve quantos foram para a fila. */
export async function sendMorningDigests(db: Database, baseUrl: string, now = new Date()) {
  const { hour, weekday } = spParts(now);
  if (weekday === "Sun" || hour < START_HOUR || hour >= END_HOUR) return 0;
  const today = todaySP(now);
  const orgs = await db
    .select({ id: organizations.id })
    .from(organizations)
    .where(eq(organizations.status, "active"));
  let queued = 0;
  for (const org of orgs) {
    const key = `digest:${org.id}`;
    const done = await db.query.appSettings.findFirst({ where: eq(appSettings.key, key) });
    if ((done?.value as { date?: string } | undefined)?.date === today) continue;
    // Precisa de um WhatsApp conectado para mandar; se não houver, tenta de novo no próximo ciclo.
    const [conn] = await db
      .select({ id: whatsappConnections.id })
      .from(whatsappConnections)
      .where(
        and(
          eq(whatsappConnections.organizationId, org.id),
          eq(whatsappConnections.status, "open"),
          eq(whatsappConnections.active, true),
        ),
      )
      .limit(1);
    if (!conn) continue;
    const team = await db
      .select({ id: users.id, name: users.name, phone: users.phone })
      .from(memberships)
      .innerJoin(users, eq(users.id, memberships.userId))
      .where(
        and(eq(memberships.organizationId, org.id), eq(memberships.active, true), isNotNull(users.phone)),
      );
    let sent = 0;
    for (const u of team) {
      if (!u.phone) continue;
      const body = await buildDigest(db, org.id, u, baseUrl, now);
      if (!body) continue;
      await db
        .insert(notificationOutbox)
        .values({ organizationId: org.id, connectionId: conn.id, userId: u.id, toPhone: u.phone, body });
      sent++;
    }
    await db
      .insert(appSettings)
      .values({ key, value: { date: today, sent } })
      .onConflictDoUpdate({
        target: appSettings.key,
        set: { value: { date: today, sent }, updatedAt: new Date() },
      });
    queued += sent;
  }
  return queued;
}
