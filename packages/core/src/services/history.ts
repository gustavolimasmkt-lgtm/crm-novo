import { auditLog, type Database, evolutionLeftovers, organizations, whatsappConnections } from "@crm/db";
import { and, eq, isNotNull, isNull, like } from "drizzle-orm";
import { type Actor, can } from "../auth/permissions.js";
import { slugify } from "../text.js";
import { type EvolutionApi, INSTANCE_PREFIX, jidToPhone } from "../whatsapp/evolution.js";
import { parseMessage, parseProtocol } from "../whatsapp/parse.js";
import { AppError } from "./errors.js";
import { notifyOrg } from "./events.js";
import { lidPairOf, relinkLidContacts } from "./lid.js";
import { storeParsedMessage } from "./messages.js";

/**
 * Importa para o CRM as mensagens que a Evolution guardou: o histórico que o celular manda ao
 * conectar e, se ainda existir, o de instâncias antigas do mesmo número (ex.: conexão excluída
 * cuja instância a Evolution não apagou). Só grava: não cria lead, não chama IA, não avisa.
 */

export type HistoryJob = {
  running: boolean;
  startedAt: Date;
  finishedAt: Date | null;
  sources: string[];
  read: number;
  imported: number;
  duplicates: number;
  skipped: number;
  /** Contatos "@lid" (sem número) ligados ao número/negociação, ou que ganharam o nome. */
  linked: number;
  named: number;
  error: string | null;
};

const PER_PAGE = 100;
const MAX_PAGES = 300;
const jobs = new Map<string, HistoryJob>();

/** Situação da importação de uma conexão desta empresa. */
export async function historyStatus(db: Database, organizationId: string, connectionId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(connectionId)) return null;
  const c = await db.query.whatsappConnections.findFirst({
    where: and(
      eq(whatsappConnections.id, connectionId),
      eq(whatsappConnections.organizationId, organizationId),
    ),
  });
  return c ? (jobs.get(c.id) ?? null) : null;
}

function requireManage(actor: Actor) {
  if (!can(actor, "connections.manage"))
    throw new AppError("forbidden", "Só administradores gerenciam conexões de WhatsApp.");
}

function orgPrefix(name: string) {
  return `${INSTANCE_PREFIX}${(slugify(name) || "empresa").replace(/-/g, "").slice(0, 16) || "empresa"}_`;
}

/**
 * De onde dá para puxar histórico: a própria instância e instâncias antigas desta empresa que a
 * Evolution ainda tem (conexões excluídas e fila de limpeza). Instância antiga só entra se for do
 * mesmo número (ou, sem número registrado, se o prefixo do nome for só desta empresa).
 */
export async function historySources(
  db: Database,
  evo: EvolutionApi,
  organizationId: string,
  connection: typeof whatsappConnections.$inferSelect,
) {
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, organizationId) });
  if (!org) return [connection.instanceName];
  const prefix = orgPrefix(org.name);
  const archived = await db
    .select({ name: whatsappConnections.instanceName, phone: whatsappConnections.phone })
    .from(whatsappConnections)
    .where(
      and(eq(whatsappConnections.organizationId, organizationId), isNotNull(whatsappConnections.deletedAt)),
    );
  const leftovers = await db
    .select({ name: evolutionLeftovers.instanceName })
    .from(evolutionLeftovers)
    .where(like(evolutionLeftovers.instanceName, `${prefix}%`));
  // Outra empresa com o mesmo começo de nome: instância sem número registrado não é confiável.
  const sameSlug = (await db.select({ name: organizations.name }).from(organizations)).filter(
    (o) => orgPrefix(o.name) === prefix,
  ).length;
  const out = [connection.instanceName];
  const candidates = [
    ...archived.map((a) => ({ name: a.name, phone: a.phone })),
    ...leftovers.map((l) => ({ name: l.name, phone: null as string | null })),
  ];
  for (const cand of candidates) {
    if (out.includes(cand.name)) continue;
    // Instância ainda usada por outra conexão ativa não é "antiga".
    const active = await db.query.whatsappConnections.findFirst({
      where: and(eq(whatsappConnections.instanceName, cand.name), isNull(whatsappConnections.deletedAt)),
    });
    if (active) continue;
    const info = await evo.fetchInstance(cand.name).catch(() => null);
    if (!info) continue;
    const owner = jidToPhone(info.ownerJid) ?? cand.phone;
    if (owner ? owner === connection.phone : sameSlug === 1) out.push(cand.name);
  }
  return out;
}

/** Começa a importação em segundo plano. Devolve a situação e a promessa (para testes). */
export async function startHistoryImport(
  db: Database,
  evo: EvolutionApi,
  actor: Actor & { userId: string },
  organizationId: string,
  connectionId: string,
) {
  requireManage(actor);
  const c = await db.query.whatsappConnections.findFirst({
    where: and(
      eq(whatsappConnections.id, connectionId),
      eq(whatsappConnections.organizationId, organizationId),
      isNull(whatsappConnections.deletedAt),
    ),
  });
  if (!c) throw new AppError("not_found", "Conexão não encontrada.");
  if (!c.active || c.status !== "open")
    throw new AppError("validation", "Conecte o WhatsApp antes de importar o histórico.");
  if (jobs.get(c.id)?.running) throw new AppError("validation", "A importação já está rodando.");

  const sources = await historySources(db, evo, organizationId, c);
  const job: HistoryJob = {
    running: true,
    startedAt: new Date(),
    finishedAt: null,
    sources,
    read: 0,
    imported: 0,
    duplicates: 0,
    skipped: 0,
    linked: 0,
    named: 0,
    error: null,
  };
  jobs.set(c.id, job);

  const done = (async () => {
    // lid -> número que aparecer em qualquer mensagem: vale para as outras do mesmo contato.
    const known = new Map<string, string>();
    try {
      for (const source of sources) {
        for (let page = 1; page <= MAX_PAGES; page++) {
          const r = await evo.findMessages(source, page, PER_PAGE);
          for (const rec of r.records) {
            job.read++;
            if (parseProtocol(rec)) {
              job.skipped++;
              continue;
            }
            const p = parseMessage(rec);
            if ("skip" in p) {
              job.skipped++;
              continue;
            }
            const pair = lidPairOf(rec);
            if (pair) known.set(pair[0], pair[1]);
            const alt = p.contactJid.endsWith("@lid") ? known.get(p.contactJid) : undefined;
            if (alt) {
              p.contactJid = alt;
              p.phone = jidToPhone(alt);
            }
            const res = await storeParsedMessage(db, c, p, { history: true });
            if (res.duplicate) job.duplicates++;
            else job.imported++;
          }
          if (!r.records.length || page >= r.pages) break;
        }
      }
      const rl = await relinkLidContacts(db, evo, organizationId, c, { known, sources });
      job.linked = rl.linked;
      job.named = rl.named;
    } catch (e) {
      job.error = (e as Error)?.message ?? String(e);
      console.error("[histórico] importação parou:", job.error);
    } finally {
      job.running = false;
      job.finishedAt = new Date();
      console.log(
        `[histórico] ${job.imported} mensagem(ns) importada(s), ${job.duplicates} já existiam, de ${job.sources.length} origem(ns); ${job.linked} contato(s) ligado(s) ao número, ${job.named} com nome`,
      );
      await db
        .insert(auditLog)
        .values({
          organizationId,
          actorId: actor.userId,
          action: "connection.history_imported",
          entity: "whatsapp_connection",
          entityId: c.id,
          data: {
            sources: job.sources,
            read: job.read,
            imported: job.imported,
            duplicates: job.duplicates,
            linked: job.linked,
            named: job.named,
            error: job.error,
          },
        })
        .catch(() => {});
      await notifyOrg(db, { o: organizationId, t: "conversation" }).catch(() => {});
    }
  })();
  return { job, done };
}
