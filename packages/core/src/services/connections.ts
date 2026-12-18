import { timingSafeEqual } from "node:crypto";
import {
  aiAgents,
  appointments,
  auditLog,
  campaigns,
  conversations,
  type Database,
  deals,
  evolutionLeftovers,
  messages,
  notificationOutbox,
  organizations,
  webhookEvents,
  whatsappConnections,
} from "@crm/db";
import { and, asc, eq, isNull, lt, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { newToken, sha256 } from "../auth/crypto.js";
import { type Actor, can } from "../auth/permissions.js";
import { slugify } from "../text.js";
import {
  type EvolutionApi,
  EvolutionError,
  type EvolutionState,
  INSTANCE_PREFIX,
  jidToPhone,
} from "../whatsapp/evolution.js";
import { AppError } from "./errors.js";
import { notifyOrg } from "./events.js";
import { processEventRow } from "./messages.js";

type ActorU = Actor & { userId: string };

/** QR code da Evolution expira em ~40s; acima disso pedimos um novo. */
const QR_TTL_MS = 35_000;

function requireManage(actor: Actor) {
  if (!can(actor, "connections.manage"))
    throw new AppError("forbidden", "Só administradores gerenciam conexões de WhatsApp.");
}

function integrationError(e: unknown, what: string): AppError {
  const detail = e instanceof EvolutionError ? e.message : (e as Error)?.message;
  console.error(`[evolution] ${what}:`, detail);
  return new AppError("integration", `Não foi possível ${what} na Evolution. Tente de novo em instantes.`);
}

export function webhookUrl(baseUrl: string, connectionId: string, token: string) {
  return `${baseUrl.replace(/\/$/, "")}/api/webhooks/evolution/${connectionId}?t=${encodeURIComponent(token)}`;
}

/** Com QR na tela, o estado é "aguardando leitura" (pending), mesmo que a Evolution diga "connecting". */
function mapStatus(state: EvolutionState, hasQr: boolean) {
  if (state === "open") return "open" as const;
  if (hasQr) return "pending" as const;
  return state === "connecting" ? ("connecting" as const) : ("close" as const);
}

export type ConnectionView = {
  id: string;
  name: string;
  status: "pending" | "connecting" | "open" | "close";
  active: boolean;
  phone: string | null;
  profileName: string | null;
  qrCode: string | null;
  connectedAt: Date | null;
  createdAt: Date;
};

function view(c: typeof whatsappConnections.$inferSelect): ConnectionView {
  return {
    id: c.id,
    name: c.name,
    status: c.status,
    active: c.active,
    phone: c.phone,
    profileName: c.profileName,
    qrCode: c.status === "open" ? null : c.qrCode,
    connectedAt: c.connectedAt,
    createdAt: c.createdAt,
  };
}

async function getOwned(db: Database, organizationId: string, id: string) {
  const c = await db.query.whatsappConnections.findFirst({
    where: and(
      eq(whatsappConnections.id, id),
      eq(whatsappConnections.organizationId, organizationId),
      isNull(whatsappConnections.deletedAt),
    ),
  });
  if (!c) throw new AppError("not_found", "Conexão não encontrada.");
  return c;
}

async function audit(
  db: Database,
  organizationId: string,
  actorId: string | null,
  action: string,
  entityId: string,
  data?: unknown,
) {
  await db
    .insert(auditLog)
    .values({ organizationId, actorId, action, entity: "whatsapp_connection", entityId, data: data ?? null });
}

export async function listConnections(db: Database, actor: Actor, organizationId: string) {
  requireManage(actor);
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, organizationId) });
  const rows = await db
    .select()
    .from(whatsappConnections)
    .where(and(eq(whatsappConnections.organizationId, organizationId), isNull(whatsappConnections.deletedAt)))
    .orderBy(asc(whatsappConnections.createdAt));
  return { connections: rows.map(view), limit: org?.limits.whatsappConnections ?? 0 };
}

export const createConnectionInput = z.object({
  name: z.string().trim().min(2, "Dê um nome para a conexão (ex.: Loja, Vendas).").max(40),
});

export async function createConnection(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  raw: z.input<typeof createConnectionInput>,
  baseUrl: string,
): Promise<ConnectionView> {
  requireManage(actor);
  const input = createConnectionInput.parse(raw);
  const org = await db.query.organizations.findFirst({ where: eq(organizations.id, organizationId) });
  if (!org) throw new AppError("not_found", "Empresa não encontrada.");
  const [{ n } = { n: 0 }] = await db
    .select({ n: sql<number>`count(*)::int` })
    .from(whatsappConnections)
    .where(
      and(eq(whatsappConnections.organizationId, organizationId), isNull(whatsappConnections.deletedAt)),
    );
  if (n >= org.limits.whatsappConnections) {
    throw new AppError(
      "limit",
      `Limite de ${org.limits.whatsappConnections} conexão(ões) do plano atingido. Fale com o administrador da plataforma.`,
    );
  }

  const slug = (slugify(org.name) || "empresa").replace(/-/g, "").slice(0, 16) || "empresa";
  const instanceName = `${INSTANCE_PREFIX}${slug}_${newToken(6)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "")
    .slice(0, 8)}`;
  const token = newToken(24);

  const [row] = await db
    .insert(whatsappConnections)
    .values({
      organizationId,
      name: input.name,
      instanceName,
      webhookTokenHash: sha256(token),
      createdBy: actor.userId,
    })
    .returning();
  if (!row) throw new Error("Falha ao gravar conexão");

  try {
    const { qr } = await evo.createInstance(instanceName);
    await evo.setWebhook(instanceName, webhookUrl(baseUrl, row.id, token));
    const [updated] = await db
      .update(whatsappConnections)
      .set({ qrCode: qr?.base64 ?? null, qrUpdatedAt: qr ? new Date() : null, updatedAt: new Date() })
      .where(eq(whatsappConnections.id, row.id))
      .returning();
    await audit(db, organizationId, actor.userId, "connection.created", row.id, { name: input.name });
    return view(updated ?? row);
  } catch (e) {
    // Não deixa sobra: remove a instância (se chegou a ser criada) e o registro.
    await evo.deleteInstance(instanceName).catch(() => {});
    await db.delete(whatsappConnections).where(eq(whatsappConnections.id, row.id));
    throw integrationError(e, "criar a conexão");
  }
}

/** Consulta a Evolution e atualiza o estado. Enquanto não conectar, garante um QR code válido. */
export async function refreshConnection(
  db: Database,
  evo: EvolutionApi,
  actor: Actor,
  organizationId: string,
  id: string,
): Promise<ConnectionView> {
  requireManage(actor);
  const c = await getOwned(db, organizationId, id);
  let state: EvolutionState;
  try {
    state = await evo.connectionState(c.instanceName);
  } catch (e) {
    throw integrationError(e, "consultar a conexão");
  }

  if (state === "open") {
    const info = await evo.fetchInstance(c.instanceName).catch(() => null);
    const [u] = await db
      .update(whatsappConnections)
      .set({
        status: "open",
        qrCode: null,
        qrUpdatedAt: null,
        phone: jidToPhone(info?.ownerJid) ?? c.phone,
        profileName: info?.profileName ?? c.profileName,
        connectedAt: c.connectedAt ?? new Date(),
        updatedAt: new Date(),
      })
      .where(eq(whatsappConnections.id, c.id))
      .returning();
    if (c.status !== "open") {
      await audit(db, organizationId, null, "connection.opened", c.id);
      // Mesmo número reconectado numa conexão nova: traz as conversas da antiga.
      await absorbSamePhoneConnections(db, organizationId, c.id).catch((e) =>
        console.error("[conexão] absorver conexão antiga:", (e as Error)?.message),
      );
    }
    return view(u ?? c);
  }

  const qrFresh = c.qrCode && c.qrUpdatedAt && Date.now() - c.qrUpdatedAt.getTime() < QR_TTL_MS;
  let qrCode = c.qrCode;
  let qrUpdatedAt = c.qrUpdatedAt;
  if (!qrFresh) {
    try {
      const r = await evo.connect(c.instanceName);
      if (r.qr?.base64) {
        qrCode = r.qr.base64;
        qrUpdatedAt = new Date();
      }
      if (r.state === "open") return refreshConnection(db, evo, actor, organizationId, id);
    } catch (e) {
      throw integrationError(e, "gerar o QR code");
    }
  }
  const [u] = await db
    .update(whatsappConnections)
    .set({ status: mapStatus(state, !!qrCode), qrCode, qrUpdatedAt, updatedAt: new Date() })
    .where(eq(whatsappConnections.id, c.id))
    .returning();
  return view(u ?? c);
}

export async function disconnectConnection(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  id: string,
) {
  requireManage(actor);
  const c = await getOwned(db, organizationId, id);
  try {
    await evo.logout(c.instanceName);
  } catch (e) {
    throw integrationError(e, "desconectar");
  }
  await db
    .update(whatsappConnections)
    // Desconectada de propósito: sai do monitor de quedas até conectar de novo.
    .set({
      status: "close",
      qrCode: null,
      qrUpdatedAt: null,
      connectedAt: null,
      downSince: null,
      downAlertedAt: null,
      updatedAt: new Date(),
    })
    .where(eq(whatsappConnections.id, c.id));
  await audit(db, organizationId, actor.userId, "connection.disconnected", c.id);
}

/**
 * Exclui a conexão. Ela some da tela e para de funcionar, mas as conversas e mensagens ficam: a linha
 * é só arquivada (apagar levava junto todo o histórico). Conexão nova do mesmo número puxa essas
 * conversas. Se a Evolution recusar apagar a instância (a v2 falha com "Connection Closed" quando o
 * WhatsApp está travado reconectando), a instância fica na fila de limpeza.
 */
export async function deleteConnection(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  id: string,
): Promise<{ pendingInEvolution: boolean }> {
  requireManage(actor);
  const c = await getOwned(db, organizationId, id);
  await evo.logout(c.instanceName).catch(() => {});
  let lastError: string | null = null;
  try {
    await evo.deleteInstance(c.instanceName);
  } catch (e) {
    lastError = (e as Error)?.message ?? String(e);
    console.error(`[evolution] excluir a conexão (vai tentar de novo depois): ${lastError}`);
  }
  const pendingInEvolution = lastError !== null;
  await db.transaction(async (tx) => {
    if (pendingInEvolution)
      await tx
        .insert(evolutionLeftovers)
        .values({ instanceName: c.instanceName, lastError })
        .onConflictDoNothing();
    await tx
      .update(whatsappConnections)
      .set({
        deletedAt: new Date(),
        active: false,
        status: "close",
        qrCode: null,
        qrUpdatedAt: null,
        downSince: null,
        downAlertedAt: null,
        checkFailedSince: null,
        updatedAt: new Date(),
      })
      .where(eq(whatsappConnections.id, c.id));
  });
  await audit(db, organizationId, actor.userId, "connection.deleted", c.id, {
    name: c.name,
    ...(pendingInEvolution ? { pendingInEvolution: true } : {}),
  });
  return { pendingInEvolution };
}

/** Quanto tempo a instância recusada fica na Evolution antes de tentar apagar de novo. */
export const LEFTOVER_GRACE_MS = 7 * 24 * 3_600_000;

/**
 * Tenta apagar de novo as instâncias que a Evolution recusou ao excluir a conexão.
 * Some da fila quando apagar (ou se a instância já não existir mais).
 */
export async function cleanupEvolutionLeftovers(db: Database, evo: EvolutionApi, limit = 10) {
  // Espera uma semana: a instância antiga ainda guarda o histórico na Evolution e dá para importar.
  const rows = await db
    .select()
    .from(evolutionLeftovers)
    .where(lt(evolutionLeftovers.createdAt, new Date(Date.now() - LEFTOVER_GRACE_MS)))
    .orderBy(asc(evolutionLeftovers.attempts), asc(evolutionLeftovers.createdAt))
    .limit(limit);
  let removed = 0;
  for (const r of rows) {
    // Nunca apaga instância que voltou a ser usada por uma conexão do CRM.
    const [inUse] = await db
      .select({ id: whatsappConnections.id })
      .from(whatsappConnections)
      .where(
        and(eq(whatsappConnections.instanceName, r.instanceName), isNull(whatsappConnections.deletedAt)),
      );
    if (inUse) {
      await db.delete(evolutionLeftovers).where(eq(evolutionLeftovers.instanceName, r.instanceName));
      continue;
    }
    try {
      await evo.logout(r.instanceName).catch(() => {});
      await evo.deleteInstance(r.instanceName);
      await db.delete(evolutionLeftovers).where(eq(evolutionLeftovers.instanceName, r.instanceName));
      removed++;
    } catch (e) {
      await db
        .update(evolutionLeftovers)
        .set({ attempts: sql`${evolutionLeftovers.attempts} + 1`, lastError: (e as Error)?.message ?? null })
        .where(eq(evolutionLeftovers.instanceName, r.instanceName));
    }
  }
  return { removed, pending: rows.length - removed };
}

export async function setConnectionActive(
  db: Database,
  actor: ActorU,
  organizationId: string,
  id: string,
  active: boolean,
) {
  requireManage(actor);
  const c = await getOwned(db, organizationId, id);
  await db
    .update(whatsappConnections)
    .set({ active, updatedAt: new Date() })
    .where(eq(whatsappConnections.id, c.id));
  await audit(
    db,
    organizationId,
    actor.userId,
    active ? "connection.activated" : "connection.deactivated",
    c.id,
  );
}

function tokenMatches(token: string, hash: string) {
  const a = Buffer.from(sha256(token));
  const b = Buffer.from(hash);
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Recebe um evento da Evolution. Valida o segredo do endereço e o nome da instância,
 * guarda o evento e já aplica os de conexão (QR e estado). Mensagens ficam pendentes
 * para o processador de mensagens.
 */
export async function handleEvolutionWebhook(
  db: Database,
  connectionId: string,
  token: string,
  payload: unknown,
): Promise<{ status: 200 | 401 | 404; stored: boolean }> {
  if (!/^[0-9a-f-]{36}$/i.test(connectionId) || !token) return { status: 401, stored: false };
  const c = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, connectionId) });
  if (!c || c.deletedAt) return { status: 404, stored: false };
  if (!tokenMatches(token, c.webhookTokenHash)) return { status: 401, stored: false };

  const p = (payload ?? {}) as Record<string, unknown>;
  if (typeof p.instance === "string" && p.instance !== c.instanceName) return { status: 401, stored: false };
  const event = String(p.event ?? "unknown")
    .toLowerCase()
    .replace(/_/g, ".");
  const data = (p.data ?? {}) as Record<string, unknown>;

  const isConnectionEvent = event === "qrcode.updated" || event === "connection.update";
  // Não guarda a imagem do QR no log de eventos (é grande e vira lixo em segundos).
  const stored = isConnectionEvent
    ? { ...p, data: { ...data, qrcode: data.qrcode ? "[omitido]" : undefined } }
    : p;
  const [ev] = await db
    .insert(webhookEvents)
    .values({ connectionId: c.id, organizationId: c.organizationId, event, payload: stored })
    .returning({ id: webhookEvents.id });

  if (isConnectionEvent) {
    if (event === "qrcode.updated") {
      const qr = (data.qrcode ?? data) as Record<string, unknown>;
      if (typeof qr.base64 === "string" && qr.base64) {
        await db
          .update(whatsappConnections)
          .set({ qrCode: qr.base64, qrUpdatedAt: new Date(), status: "pending", updatedAt: new Date() })
          .where(eq(whatsappConnections.id, c.id));
      }
    } else {
      const state = data.state === "open" || data.state === "connecting" ? data.state : "close";
      const phone = jidToPhone(typeof data.wuid === "string" ? data.wuid : null);
      await db
        .update(whatsappConnections)
        .set({
          status: state === "close" && c.status === "pending" ? "pending" : state,
          ...(state === "open"
            ? {
                qrCode: null,
                qrUpdatedAt: null,
                connectedAt: c.connectedAt ?? new Date(),
                ...(phone ? { phone } : {}),
                ...(typeof data.profileName === "string" ? { profileName: data.profileName } : {}),
              }
            : {}),
          updatedAt: new Date(),
        })
        .where(eq(whatsappConnections.id, c.id));
      if (state !== c.status && (state === "open" || c.status === "open")) {
        await audit(db, c.organizationId, null, `connection.${state}`, c.id);
      }
      // Conectou pelo aviso da Evolution (antes da tela consultar): também puxa as conversas da antiga.
      if (state === "open" && c.status !== "open")
        await absorbSamePhoneConnections(db, c.organizationId, c.id).catch((e) =>
          console.error("[conexão] absorver conexão antiga:", (e as Error)?.message),
        );
    }
    if (ev)
      await db
        .update(webhookEvents)
        .set({ processedAt: new Date(), attempts: 1 })
        .where(eq(webhookEvents.id, ev.id));
    await notifyOrg(db, { o: c.organizationId, t: "connection" });
  } else if (ev) {
    // Mensagens: processa já; se falhar, o evento fica pendente e o reprocessador tenta de novo.
    const row = await db.query.webhookEvents.findFirst({ where: eq(webhookEvents.id, ev.id) });
    if (row) await processEventRow(db, row);
  }
  return { status: 200, stored: true };
}

/** Master ajusta os limites do plano de uma empresa. */
export const limitsInput = z.object({
  whatsappConnections: z.coerce.number().int().min(0).max(50),
  aiCreditsMonthly: z.coerce.number().int().min(0).max(10_000_000),
});

export async function updateOrganizationLimits(
  db: Database,
  actor: ActorU,
  organizationId: string,
  raw: z.input<typeof limitsInput>,
) {
  if (!actor.isMaster) throw new AppError("forbidden", "Apenas o Master altera limites.");
  const limits = limitsInput.parse(raw);
  await db
    .update(organizations)
    .set({ limits, updatedAt: new Date() })
    .where(eq(organizations.id, organizationId));
  await db.insert(auditLog).values({
    organizationId,
    actorId: actor.userId,
    action: "organization.limits",
    entity: "organization",
    entityId: organizationId,
    data: limits,
  });
}

/**
 * Quando o mesmo número é conectado de novo numa conexão nova, as conversas antigas
 * ficam presas na conexão velha (não dá para responder e o cliente vira conversa duplicada).
 * Aqui tudo que era da(s) conexão(ões) antiga(s) do mesmo número passa para a nova.
 * Se o contato já tem conversa na nova, as mensagens dela vão para a antiga (que tem o histórico)
 * e a nova é apagada. A conexão antiga fica sem nada e desativada.
 */
export async function absorbSamePhoneConnections(db: Database, organizationId: string, toId: string) {
  const to = await getOwned(db, organizationId, toId);
  if (!to.phone) return { moved: 0, merged: 0 };
  const olds = await db.query.whatsappConnections.findMany({
    where: and(
      eq(whatsappConnections.organizationId, organizationId),
      eq(whatsappConnections.phone, to.phone),
      ne(whatsappConnections.id, toId),
      // A mesma conta pode estar aberta em duas conexões (aparelhos conectados): não mexe na que
      // continua funcionando, só na que caiu.
      ne(whatsappConnections.status, "open"),
    ),
  });
  let moved = 0;
  let merged = 0;
  for (const old of olds) {
    await db.transaction(async (tx) => {
      // Mensagens que a conexão nova recebeu de novo (sincronização) e já existiam na antiga.
      await tx.execute(sql`
        delete from ${messages} n using ${messages} o
        where n.connection_id = ${toId}::uuid and o.connection_id = ${old.id}::uuid
          and n.external_id is not null and n.external_id = o.external_id`);
      // Contato com conversa nas duas: junta na antiga e apaga a nova.
      const list = (await tx.execute(sql`
        select o.id as old_id, n.id as new_id from ${conversations} o
        join ${conversations} n on n.contact_id = o.contact_id and n.connection_id = ${toId}::uuid
        where o.connection_id = ${old.id}::uuid`)) as unknown as { old_id: string; new_id: string }[];
      for (const p of list) {
        await tx.execute(
          sql`update ${messages} set conversation_id = ${p.old_id}::uuid where conversation_id = ${p.new_id}::uuid`,
        );
        await tx.execute(sql`
          update ${conversations} o set
            unread_count = o.unread_count + n.unread_count,
            status = case when n.last_message_at > coalesce(o.last_message_at, 'epoch') then n.status else o.status end,
            last_message_at = greatest(o.last_message_at, n.last_message_at),
            last_message_preview = case when n.last_message_at > coalesce(o.last_message_at, 'epoch') then n.last_message_preview else o.last_message_preview end,
            last_message_from_me = case when n.last_message_at > coalesce(o.last_message_at, 'epoch') then n.last_message_from_me else o.last_message_from_me end
          from ${conversations} n where o.id = ${p.old_id}::uuid and n.id = ${p.new_id}::uuid`);
        await tx.delete(conversations).where(eq(conversations.id, p.new_id));
        merged++;
      }
      const r = await tx
        .update(conversations)
        .set({ connectionId: toId })
        .where(eq(conversations.connectionId, old.id))
        .returning({ id: conversations.id });
      moved += r.length;
      await tx.update(messages).set({ connectionId: toId }).where(eq(messages.connectionId, old.id));
      await tx.update(deals).set({ connectionId: toId }).where(eq(deals.connectionId, old.id));
      await tx.update(aiAgents).set({ connectionId: toId }).where(eq(aiAgents.connectionId, old.id));
      await tx.update(appointments).set({ connectionId: toId }).where(eq(appointments.connectionId, old.id));
      await tx.update(campaigns).set({ connectionId: toId }).where(eq(campaigns.connectionId, old.id));
      await tx
        .update(notificationOutbox)
        .set({ connectionId: toId })
        .where(eq(notificationOutbox.connectionId, old.id));
      await tx
        .update(whatsappConnections)
        .set({ active: false, updatedAt: new Date() })
        .where(eq(whatsappConnections.id, old.id));
    });
    await audit(db, organizationId, null, "connection.absorbed", toId, { from: old.id, moved, merged });
  }
  return { moved, merged };
}

/** Versão chamada pela tela/API: só quem gerencia conexões. */
export async function absorbConnection(db: Database, actor: Actor, organizationId: string, toId: string) {
  requireManage(actor);
  return absorbSamePhoneConnections(db, organizationId, toId);
}
