import {
  aiJobs,
  auditLog,
  contacts,
  conversations,
  type Database,
  type MessageType,
  memberships,
  messageMedia,
  messages,
  users,
  whatsappConnections,
} from "@crm/db";
import {
  and,
  desc,
  eq,
  gt,
  ilike,
  inArray,
  isNotNull,
  isNull,
  lt,
  notInArray,
  or,
  type SQL,
  sql,
} from "drizzle-orm";
import { z } from "zod";
import type { Transcriber } from "../ai/transcribe.js";
import { type Actor, can } from "../auth/permissions.js";
import { fillDayPeriod } from "../text.js";
import {
  type EvolutionApi,
  EvolutionError,
  jidToTarget,
  normalizePhoneInput,
  type Quoted,
} from "../whatsapp/evolution.js";
import { previewOf } from "../whatsapp/parse.js";
import { syncDealAssignee } from "./crm.js";
import { AppError } from "./errors.js";
import { notifyOrg } from "./events.js";
import { upsertContactAndConversation } from "./messages.js";

type ActorU = Actor & { userId: string };

export const MAX_MEDIA_BYTES = 16 * 1024 * 1024;

/** Vendedor e atendente veem as conversas deles e as sem dono; admin, gestor e Master veem todas. */
function visibility(actor: ActorU): SQL | undefined {
  if (can(actor, "conversations.view_all")) return undefined;
  return or(eq(conversations.assignedUserId, actor.userId), isNull(conversations.assignedUserId));
}

export type ConversationFilter = "open" | "unread" | "closed" | "all" | "mine";

export type ConversationListItem = {
  id: string;
  status: "open" | "closed";
  unreadCount: number;
  lastMessageAt: Date | null;
  lastMessagePreview: string | null;
  lastMessageFromMe: boolean | null;
  contactId: string;
  contactName: string | null;
  contactPushName: string | null;
  contactPhone: string | null;
  connectionId: string;
  connectionName: string;
  connectionPhone: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  aiPaused: boolean;
  aiPausedReason: string | null;
};

const listColumns = {
  id: conversations.id,
  status: conversations.status,
  unreadCount: conversations.unreadCount,
  lastMessageAt: conversations.lastMessageAt,
  lastMessagePreview: conversations.lastMessagePreview,
  lastMessageFromMe: conversations.lastMessageFromMe,
  contactId: contacts.id,
  contactName: contacts.name,
  contactPushName: contacts.pushName,
  contactPhone: contacts.phone,
  connectionId: whatsappConnections.id,
  connectionName: whatsappConnections.name,
  connectionPhone: whatsappConnections.phone,
  assignedUserId: conversations.assignedUserId,
  assignedUserName: users.name,
  aiPaused: conversations.aiPaused,
  aiPausedReason: conversations.aiPausedReason,
  aiSummary: conversations.aiSummary,
  aiSummaryAt: conversations.aiSummaryAt,
};

function baseQuery(db: Database) {
  return db
    .select(listColumns)
    .from(conversations)
    .innerJoin(contacts, eq(contacts.id, conversations.contactId))
    .innerJoin(whatsappConnections, eq(whatsappConnections.id, conversations.connectionId))
    .leftJoin(users, eq(users.id, conversations.assignedUserId));
}

export async function listConversations(
  db: Database,
  actor: ActorU,
  organizationId: string,
  opts: { filter?: ConversationFilter; q?: string; stageId?: string; limit?: number } = {},
): Promise<ConversationListItem[]> {
  const conds: (SQL | undefined)[] = [eq(conversations.organizationId, organizationId), visibility(actor)];
  const f = opts.filter ?? "open";
  if (f === "open") conds.push(eq(conversations.status, "open"));
  if (f === "closed") conds.push(eq(conversations.status, "closed"));
  if (f === "unread") conds.push(sql`${conversations.unreadCount} > 0`);
  if (f === "mine") conds.push(eq(conversations.assignedUserId, actor.userId));
  // Etapa do CRM: o contato tem negociação nessa etapa ("none" = sem negociação aberta).
  if (opts.stageId === "none")
    conds.push(sql`not exists (select 1 from deals d join pipeline_stages s on s.id = d.stage_id
      where d.contact_id = "conversations"."contact_id" and d.organization_id = "conversations"."organization_id"
        and s.kind in ('open','scheduled'))`);
  else if (opts.stageId && /^[0-9a-f-]{36}$/i.test(opts.stageId))
    conds.push(sql`exists (select 1 from deals d where d.contact_id = "conversations"."contact_id"
      and d.organization_id = "conversations"."organization_id" and d.stage_id = ${opts.stageId})`);
  const q = opts.q?.trim();
  if (q) {
    const digits = q.replace(/\D/g, "");
    conds.push(
      or(
        ilike(contacts.name, `%${q}%`),
        ilike(contacts.pushName, `%${q}%`),
        digits.length >= 3 ? ilike(contacts.phone, `%${digits}%`) : undefined,
      ),
    );
  }
  return baseQuery(db)
    .where(and(...conds))
    .orderBy(sql`${conversations.lastMessageAt} desc nulls last`)
    .limit(Math.min(opts.limit ?? 100, 200));
}

export async function getConversation(db: Database, actor: ActorU, organizationId: string, id: string) {
  if (!/^[0-9a-f-]{36}$/i.test(id)) throw new AppError("not_found", "Conversa não encontrada.");
  const [row] = await baseQuery(db)
    .where(and(eq(conversations.id, id), eq(conversations.organizationId, organizationId), visibility(actor)))
    .limit(1);
  if (!row) throw new AppError("not_found", "Conversa não encontrada.");
  return row;
}

export type MessageItem = {
  id: string;
  direction: "in" | "out";
  type: MessageType;
  body: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  /** O WhatsApp não entrega mais a mídia (expirou). */
  mediaGone: boolean;
  status: "pending" | "sent" | "delivered" | "read" | "failed";
  error: string | null;
  sentAt: Date;
  sentByName: string | null;
  sentByAi: boolean;
  internal: boolean;
  transcript: string | null;
  editedAt: Date | null;
  deletedAt: Date | null;
  automation: string | null;
  quoted: { body: string | null; type: MessageType; fromMe: boolean } | null;
  canEdit: boolean;
  canDelete: boolean;
};

const EDIT_WINDOW_MS = 15 * 60_000;
const DELETE_WINDOW_MS = 48 * 3600_000;

/** Quem pode editar/apagar: quem enviou ou gestor; só mensagens nossas já aceitas pelo WhatsApp. */
function modifiable(
  actor: ActorU,
  m: {
    direction: string;
    internal: boolean;
    externalId: string | null;
    deletedAt: Date | null;
    sentByUserId: string | null;
    sentAt: Date;
  },
) {
  return (
    m.direction === "out" &&
    !m.internal &&
    !!m.externalId &&
    !m.deletedAt &&
    (m.sentByUserId === actor.userId || can(actor, "deals.view_all"))
  );
}

export async function listMessages(
  db: Database,
  actor: ActorU,
  organizationId: string,
  conversationId: string,
  opts: { before?: Date; limit?: number } = {},
): Promise<MessageItem[]> {
  await getConversation(db, actor, organizationId, conversationId);
  const rows = await db
    .select({
      id: messages.id,
      direction: messages.direction,
      type: messages.type,
      body: messages.body,
      mediaMime: messages.mediaMime,
      mediaName: messages.mediaName,
      mediaGone: sql<boolean>`${messages.mediaGoneAt} is not null`,
      status: messages.status,
      error: messages.error,
      sentAt: messages.sentAt,
      sentByName: users.name,
      sentByAi: messages.sentByAi,
      internal: messages.internal,
      transcript: messages.transcript,
      editedAt: messages.editedAt,
      deletedAt: messages.deletedAt,
      automation: messages.automation,
      externalId: messages.externalId,
      sentByUserId: messages.sentByUserId,
      quotedBody: sql<
        string | null
      >`(select q.body from messages q where q.conversation_id = ${messages.conversationId}
        and (q.id = ${messages.quotedId} or q.external_id = ${messages.quotedExternalId}) limit 1)`,
      quotedType: sql<MessageType | null>`(select q.type from messages q where q.conversation_id = ${messages.conversationId}
        and (q.id = ${messages.quotedId} or q.external_id = ${messages.quotedExternalId}) limit 1)`,
      quotedDirection: sql<
        string | null
      >`(select q.direction from messages q where q.conversation_id = ${messages.conversationId}
        and (q.id = ${messages.quotedId} or q.external_id = ${messages.quotedExternalId}) limit 1)`,
    })
    .from(messages)
    .leftJoin(users, eq(users.id, messages.sentByUserId))
    .where(
      and(
        eq(messages.conversationId, conversationId),
        opts.before ? lt(messages.sentAt, opts.before) : undefined,
      ),
    )
    .orderBy(desc(messages.sentAt), desc(messages.createdAt))
    .limit(Math.min(opts.limit ?? 60, 200));
  const now = Date.now();
  return rows.reverse().map(({ externalId, sentByUserId, quotedBody, quotedType, quotedDirection, ...m }) => {
    const mod = modifiable(actor, { ...m, externalId, sentByUserId });
    return {
      ...m,
      quoted: quotedType ? { body: quotedBody, type: quotedType, fromMe: quotedDirection === "out" } : null,
      canEdit: mod && m.type === "text" && now - m.sentAt.getTime() < EDIT_WINDOW_MS,
      canDelete: mod && now - m.sentAt.getTime() < DELETE_WINDOW_MS,
    };
  });
}

export async function markConversationRead(db: Database, actor: ActorU, organizationId: string, id: string) {
  const c = await getConversation(db, actor, organizationId, id);
  if (c.unreadCount === 0) return;
  await db.update(conversations).set({ unreadCount: 0 }).where(eq(conversations.id, id));
  await notifyOrg(db, { o: organizationId, t: "conversation", c: id });
}

export async function setConversationStatus(
  db: Database,
  actor: ActorU,
  organizationId: string,
  id: string,
  status: "open" | "closed",
) {
  await getConversation(db, actor, organizationId, id);
  await db
    .update(conversations)
    .set({ status, ...(status === "closed" ? { unreadCount: 0 } : {}), updatedAt: new Date() })
    .where(eq(conversations.id, id));
  await db.insert(auditLog).values({
    organizationId,
    actorId: actor.userId,
    action: `conversation.${status}`,
    entity: "conversation",
    entityId: id,
  });
  await notifyOrg(db, { o: organizationId, t: "conversation", c: id });
}

/** Atribui a conversa. Qualquer um puxa para si uma conversa sem dono; passar para outra pessoa exige gestor/admin. */
export async function assignConversation(
  db: Database,
  actor: ActorU,
  organizationId: string,
  id: string,
  userId: string | null,
) {
  const c = await getConversation(db, actor, organizationId, id);
  const self = userId === actor.userId;
  if (!can(actor, "conversations.view_all")) {
    if (!self || !can(actor, "conversations.take"))
      throw new AppError("forbidden", "Você só pode puxar conversas para você.");
    if (c.assignedUserId && c.assignedUserId !== actor.userId)
      throw new AppError("forbidden", "Essa conversa já tem responsável.");
  }
  if (userId) {
    const m = await db.query.memberships.findFirst({
      where: and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.userId, userId),
        eq(memberships.active, true),
      ),
    });
    if (!m && !self) throw new AppError("validation", "Essa pessoa não faz parte da equipe.");
  }
  await db
    .update(conversations)
    .set({ assignedUserId: userId, updatedAt: new Date() })
    .where(eq(conversations.id, id));
  await syncDealAssignee(db, organizationId, c.contactId, userId);
  await db.insert(auditLog).values({
    organizationId,
    actorId: actor.userId,
    action: "conversation.assigned",
    entity: "conversation",
    entityId: id,
    data: { userId },
  });
  await notifyOrg(db, { o: organizationId, t: "conversation", c: id });
}

export async function listAssignableUsers(db: Database, organizationId: string) {
  return db
    .select({ id: users.id, name: users.name })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(and(eq(memberships.organizationId, organizationId), eq(memberships.active, true)))
    .orderBy(users.name);
}

export const sendInput = z.object({
  replyTo: z.string().uuid().optional(),
  text: z.string().max(4096, "Mensagem longa demais (máximo 4096 caracteres).").optional(),
  file: z
    .object({ name: z.string().max(200), mime: z.string().max(120), data: z.instanceof(Buffer) })
    .optional(),
});

function kindOf(mime: string): MessageType {
  if (mime.startsWith("image/") && mime !== "image/webp") return "image";
  if (mime.startsWith("video/")) return "video";
  if (mime.startsWith("audio/")) return "audio";
  return "document";
}

async function loadSendContext(db: Database, actor: ActorU, organizationId: string, conversationId: string) {
  const conv = await getConversation(db, actor, organizationId, conversationId);
  const connection = await db.query.whatsappConnections.findFirst({
    where: eq(whatsappConnections.id, conv.connectionId),
  });
  const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, conv.contactId) });
  if (!connection || !contact) throw new AppError("not_found", "Conversa não encontrada.");
  if (!connection.active)
    throw new AppError("validation", "Essa conexão está desativada. Ative em Conexões.");
  if (connection.status !== "open")
    throw new AppError("validation", "O WhatsApp dessa conexão está desconectado. Reconecte em Conexões.");
  return { conv, connection, contact };
}

/** Envia texto ou arquivo. A mensagem é gravada antes (pendente) e atualizada com o resultado. */
export async function sendMessage(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  conversationId: string,
  raw: z.input<typeof sendInput>,
) {
  const input = sendInput.parse(raw);
  const text = fillDayPeriod(input.text?.trim() ?? "") || null;
  if (!text && !input.file) throw new AppError("validation", "Escreva uma mensagem ou anexe um arquivo.");
  if (input.file && input.file.data.length > MAX_MEDIA_BYTES)
    throw new AppError("validation", "Arquivo grande demais (máximo 16 MB).");
  const { conv, connection, contact } = await loadSendContext(db, actor, organizationId, conversationId);
  const target = input.replyTo
    ? await db.query.messages.findFirst({
        where: and(eq(messages.id, input.replyTo), eq(messages.conversationId, conversationId)),
      })
    : null;
  const quoted =
    target?.externalId && !target.internal
      ? { externalId: target.externalId, text: target.body ?? previewOf(target.type, null) }
      : undefined;

  const type: MessageType = input.file ? kindOf(input.file.mime) : "text";
  const [msg] = await db
    .insert(messages)
    .values({
      organizationId,
      conversationId,
      connectionId: connection.id,
      direction: "out",
      type,
      body: type === "audio" ? null : text,
      mediaMime: input.file?.mime ?? null,
      mediaName: input.file?.name ?? null,
      status: "pending",
      sentByUserId: actor.userId,
      quotedId: quoted ? target?.id : null,
      quotedExternalId: quoted?.externalId ?? null,
    })
    .returning();
  if (!msg) throw new Error("Falha ao gravar mensagem");
  if (input.file) {
    await db.insert(messageMedia).values({
      messageId: msg.id,
      mime: input.file.mime,
      fileName: input.file.name,
      data: input.file.data,
    });
  }
  // Responder conversa sem dono assume a conversa.
  const assign = !conv.assignedUserId && !actor.isMaster ? { assignedUserId: actor.userId } : {};
  await db
    .update(conversations)
    .set({
      lastMessageAt: msg.sentAt,
      lastMessagePreview: previewOf(type, text),
      lastMessageFromMe: true,
      unreadCount: 0,
      status: "open",
      // Equipe respondeu: a próxima mensagem do cliente pode gerar aviso de novo.
      lastNotifiedAt: null,
      ...assign,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId));
  if (assign.assignedUserId)
    await syncDealAssignee(db, organizationId, conv.contactId, assign.assignedUserId);
  // Atendente respondeu: a IA sai desta conversa até alguém religar.
  await db
    .update(conversations)
    .set({ aiPaused: true, aiPausedReason: "Um atendente respondeu" })
    .where(and(eq(conversations.id, conversationId), eq(conversations.aiPaused, false)));
  await db.delete(aiJobs).where(eq(aiJobs.conversationId, conversationId));
  await notifyOrg(db, { o: organizationId, t: "message", c: conversationId });

  await deliver(db, evo, organizationId, msg.id, connection.instanceName, jidToTarget(contact.waJid), {
    type,
    text,
    file: input.file,
    quoted,
  });
  return msg.id;
}

async function deliver(
  db: Database,
  evo: EvolutionApi,
  organizationId: string,
  messageId: string,
  instanceName: string,
  to: string,
  m: {
    type: MessageType;
    text: string | null;
    file?: { name: string; mime: string; data: Buffer };
    delay?: number;
    quoted?: Quoted;
  },
) {
  try {
    let r: Awaited<ReturnType<EvolutionApi["sendText"]>>;
    if (!m.file)
      r = await evo.sendText(instanceName, to, m.text ?? "", {
        ...(m.delay ? { delay: m.delay } : {}),
        ...(m.quoted ? { quoted: m.quoted } : {}),
      });
    else if (m.type === "audio") r = await evo.sendAudio(instanceName, to, m.file.data.toString("base64"));
    else
      r = await evo.sendMedia(instanceName, to, {
        kind: m.type === "image" ? "image" : m.type === "video" ? "video" : "document",
        mime: m.file.mime,
        base64: m.file.data.toString("base64"),
        fileName: m.file.name,
        caption: m.text ?? undefined,
        quoted: m.quoted,
      });
    // O eco (send.message/messages.upsert) pode chegar antes desta resposta; se já gravou, une os dois.
    // Une com o eco numa transação; se o eco entrar no meio, tenta de novo.
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        await db.transaction(async (tx) => {
          await tx
            .delete(messages)
            .where(and(eq(messages.externalId, r.externalId), sql`${messages.id} <> ${messageId}`));
          await tx
            .update(messages)
            .set({ externalId: r.externalId, status: "sent", error: null, raw: r.raw as object })
            .where(eq(messages.id, messageId));
        });
        break;
      } catch (err) {
        const e2 = err as { message?: string; code?: string; cause?: { message?: string; code?: string } };
        const info = `${e2.message ?? ""} ${e2.code ?? ""} ${e2.cause?.message ?? ""} ${e2.cause?.code ?? ""}`;
        if (attempt === 2 || !/duplicate|unique|23505/i.test(info)) throw err;
      }
    }
  } catch (e) {
    const detail = e instanceof EvolutionError ? e.message : String((e as Error)?.message ?? e);
    console.error("[envio]", detail);
    await db
      .update(messages)
      .set({ status: "failed", error: "Não foi possível enviar. Tente de novo." })
      .where(eq(messages.id, messageId));
  }
  const row = await db.query.messages.findFirst({ where: eq(messages.id, messageId) });
  await notifyOrg(db, { o: organizationId, t: "message", c: row?.conversationId });
}

/** Tenta de novo uma mensagem que falhou. */
export async function retryMessage(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  messageId: string,
) {
  const msg = await db.query.messages.findFirst({
    where: and(eq(messages.id, messageId), eq(messages.organizationId, organizationId)),
  });
  if (!msg || msg.direction !== "out") throw new AppError("not_found", "Mensagem não encontrada.");
  if (msg.status !== "failed") return;
  const { connection, contact } = await loadSendContext(db, actor, organizationId, msg.conversationId);
  const media = await db.query.messageMedia.findFirst({ where: eq(messageMedia.messageId, msg.id) });
  await db.update(messages).set({ status: "pending", error: null }).where(eq(messages.id, msg.id));
  await deliver(db, evo, organizationId, msg.id, connection.instanceName, jidToTarget(contact.waJid), {
    type: msg.type,
    text: msg.body,
    file: media ? { name: media.fileName ?? "arquivo", mime: media.mime, data: media.data } : undefined,
  });
}

/** Devolve a mídia da mensagem; na primeira vez baixa da Evolution e guarda. */
export async function getMessageMedia(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  messageId: string,
) {
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) throw new AppError("not_found", "Mídia não encontrada.");
  const msg = await db.query.messages.findFirst({
    where: and(eq(messages.id, messageId), eq(messages.organizationId, organizationId)),
  });
  if (!msg) throw new AppError("not_found", "Mídia não encontrada.");
  await getConversation(db, actor, organizationId, msg.conversationId);
  return loadMessageMedia(db, evo, msg);
}

const MEDIA_GONE = "Essa mídia expirou no WhatsApp e não dá mais para baixar.";

/** Mídia da mensagem (sem checar permissão): usa o cache ou baixa da Evolution e guarda. */
async function loadMessageMedia(db: Database, evo: EvolutionApi, msg: typeof messages.$inferSelect) {
  const cached = await db.query.messageMedia.findFirst({ where: eq(messageMedia.messageId, msg.id) });
  if (cached) return { mime: cached.mime, fileName: cached.fileName, data: cached.data };
  if (!msg.raw) throw new AppError("not_found", "Mídia não disponível.");
  // Já sabemos que o WhatsApp não entrega mais: responde na hora, sem ir na Evolution.
  if (msg.mediaGoneAt) throw new AppError("not_found", MEDIA_GONE);
  const connection = await db.query.whatsappConnections.findFirst({
    where: eq(whatsappConnections.id, msg.connectionId),
  });
  if (!connection) throw new AppError("not_found", "Mídia não disponível.");
  let got: Awaited<ReturnType<EvolutionApi["getMedia"]>>;
  try {
    got = await evo.getMedia(connection.instanceName, msg.raw);
  } catch (e) {
    const err = (e as Error).message;
    // 400/404/410: o link da mídia expirou no WhatsApp; nunca mais vai baixar. Marca e não tenta de novo.
    const status = (e as { status?: number }).status;
    if (status === 400 || status === 404 || status === 410) {
      await db.update(messages).set({ mediaGoneAt: new Date() }).where(eq(messages.id, msg.id));
      throw new AppError("not_found", MEDIA_GONE);
    }
    console.error("[mídia]", err);
    throw new AppError("integration", "Não foi possível baixar a mídia agora.");
  }
  const data = Buffer.from(got.base64, "base64");
  const mime =
    (got.mime ?? msg.mediaMime ?? "application/octet-stream").split(";")[0]?.trim() ||
    "application/octet-stream";
  const fileName = got.fileName ?? msg.mediaName;
  if (data.length <= MAX_MEDIA_BYTES) {
    await db.insert(messageMedia).values({ messageId: msg.id, mime, fileName, data }).onConflictDoNothing();
  }
  return { mime, fileName, data };
}

const prefetchFailures = new Map<string, number>();

/**
 * Timer: baixa da Evolution, em segundo plano, fotos, áudios e figurinhas dos últimos 7 dias que
 * ainda não estão guardados. Assim a conversa abre com a mídia na hora (antes só baixava quando
 * alguém abria, e a Evolution às vezes leva segundos). Desiste de uma mídia depois de 3 falhas.
 */
export async function prefetchRecentMedia(db: Database, evo: EvolutionApi, limit = 6) {
  const failed = [...prefetchFailures].filter(([, n]) => n >= 3).map(([id]) => id);
  const rows = await db
    .select()
    .from(messages)
    .where(
      and(
        inArray(messages.type, ["image", "audio", "sticker"]),
        isNotNull(messages.raw),
        isNull(messages.deletedAt),
        isNull(messages.mediaGoneAt),
        gt(messages.createdAt, new Date(Date.now() - 7 * 86_400_000)),
        sql`not exists (select 1 from message_media mm where mm.message_id = ${messages.id})`,
        failed.length ? notInArray(messages.id, failed) : undefined,
      ),
    )
    .orderBy(desc(messages.createdAt))
    .limit(limit);
  let saved = 0;
  for (const m of rows) {
    try {
      const got = await loadMessageMedia(db, evo, m);
      // Grande demais para guardar: não tenta de novo a cada rodada.
      if (got.data.length > MAX_MEDIA_BYTES) prefetchFailures.set(m.id, 3);
      else {
        prefetchFailures.delete(m.id);
        saved++;
      }
    } catch {
      prefetchFailures.set(m.id, (prefetchFailures.get(m.id) ?? 0) + 1);
      if (prefetchFailures.size > 500) prefetchFailures.delete(prefetchFailures.keys().next().value ?? "");
    }
  }
  return saved;
}

const transcribeFailures = new Map<string, number>();
/** Chave recusada pelo serviço (401/403): pausa tudo por um tempo em vez de queimar áudio por áudio. */
let transcribeAuthPausedUntil = 0;
const AUTH_PAUSE_MS = 10 * 60_000;

/**
 * Ordem da fila de transcrição (a cota do serviço é curta, então gasta primeiro no que importa):
 * 0 = conversa com mensagem hoje (horário de Brasília), 1 = contato com negociação aberta,
 * 2 = resto, 3 = contato só com negociação ganha/perdida.
 */
const transcribePriority = sql`(
  select case
    when c.last_message_at >= (date_trunc('day', now() at time zone 'America/Sao_Paulo') at time zone 'America/Sao_Paulo') then 0
    when exists (
      select 1 from deals d join pipeline_stages s on s.id = d.stage_id
      where d.contact_id = c.contact_id and s.kind in ('open', 'scheduled')
    ) then 1
    when exists (select 1 from deals d where d.contact_id = c.contact_id) then 3
    else 2
  end
  from conversations c where c.id = ${messages.conversationId}
)`;

/**
 * Timer: transcreve em segundo plano os áudios (recebidos e enviados pela equipe) que ainda não têm
 * texto, dos mais novos para os mais antigos. Assim o histórico antigo também ganha transcrição e
 * os áudios novos aparecem com texto sem ninguém clicar. Pula os áudios de envio automático
 * (são sempre os mesmos) e desiste de um áudio depois de 3 falhas.
 */
export async function transcribePendingAudio(
  db: Database,
  evo: EvolutionApi,
  stt: Transcriber,
  limit = 3,
  now = Date.now(),
) {
  if (now < transcribeAuthPausedUntil) return 0;
  const failed = [...transcribeFailures].filter(([, n]) => n >= 3).map(([id]) => id);
  const rows = await db
    .select({ id: messages.id, organizationId: messages.organizationId })
    .from(messages)
    .where(
      and(
        eq(messages.type, "audio"),
        isNull(messages.transcript),
        isNull(messages.deletedAt),
        // Áudio que expirou no WhatsApp não tem como transcrever.
        isNull(messages.mediaGoneAt),
        isNull(messages.automation),
        eq(messages.internal, false),
        sql`(${messages.raw} is not null or exists (select 1 from message_media mm where mm.message_id = ${messages.id}))`,
        failed.length ? notInArray(messages.id, failed) : undefined,
      ),
    )
    .orderBy(transcribePriority, desc(messages.sentAt))
    .limit(limit);
  let done = 0;
  for (const m of rows) {
    try {
      await transcribeMessage(db, evo, stt, m.organizationId, m.id);
      transcribeFailures.delete(m.id);
      done++;
    } catch (e) {
      const msg = (e as Error)?.message ?? String(e);
      // Limite de pedidos por minuto do serviço (429): não é falha do áudio; para e tenta na próxima rodada.
      if (/\(429\)/.test(msg)) break;
      // Chave inválida ou sem permissão (401/403): o problema é da configuração, não do áudio.
      // Não conta falha para o áudio, avisa uma vez e só tenta de novo daqui a 10 minutos.
      if (/\((401|403)\)/.test(msg)) {
        console.error(
          `[transcrição] o serviço recusou a chave (TRANSCRIBE_API_KEY): ${msg}. Pausado por 10 min.`,
        );
        transcribeAuthPausedUntil = now + AUTH_PAUSE_MS;
        break;
      }
      console.error(`[transcrição] mensagem ${m.id}:`, msg);
      // Áudio grande demais não vai passar nunca: não tenta de novo.
      const big = /grande demais/i.test(msg);
      transcribeFailures.set(m.id, big ? 3 : (transcribeFailures.get(m.id) ?? 0) + 1);
      if (transcribeFailures.size > 2000)
        transcribeFailures.delete(transcribeFailures.keys().next().value ?? "");
    }
  }
  return done;
}

export const startInput = z.object({
  connectionId: z.string().uuid("Escolha a conexão."),
  phone: z.string().min(8, "Digite o número com DDD."),
  brazil: z.boolean().default(true),
  landline: z.boolean().default(false),
});

/** Inicia (ou reabre) conversa com um número. Confere na Evolution se o número tem WhatsApp. */
export async function startConversation(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  raw: z.input<typeof startInput>,
) {
  if (!can(actor, "conversations.take")) throw new AppError("forbidden", "Sem permissão.");
  const input = startInput.parse(raw);
  const connection = await db.query.whatsappConnections.findFirst({
    where: and(
      eq(whatsappConnections.id, input.connectionId),
      eq(whatsappConnections.organizationId, organizationId),
    ),
  });
  if (!connection) throw new AppError("not_found", "Conexão não encontrada.");
  if (connection.status !== "open") throw new AppError("validation", "Essa conexão está desconectada.");
  const phone = normalizePhoneInput(input.phone, { brazil: input.brazil, landline: input.landline });
  if (!phone) throw new AppError("validation", "Número inválido. Digite com DDD, ex.: 48 99999-9999.");

  let jid = `${phone}@s.whatsapp.net`;
  let verified = false;
  try {
    const [r] = await evo.checkNumbers(connection.instanceName, [phone]);
    if (r && !r.exists) throw new AppError("validation", "Esse número não tem WhatsApp.");
    if (r?.jid) {
      jid = r.jid;
      verified = true;
    }
  } catch (e) {
    if (e instanceof AppError) throw e;
    console.error("[checagem de número]", (e as Error).message);
  }
  const realPhone = jid.endsWith("@s.whatsapp.net") ? (jid.split("@")[0] ?? phone) : phone;
  const { conversation } = await upsertContactAndConversation(db, connection, {
    contactJid: jid,
    phone: realPhone,
    fromMe: true,
    verified,
  });
  const conv = await db.query.conversations.findFirst({ where: eq(conversations.id, conversation.id) });
  if (
    conv &&
    !can(actor, "conversations.view_all") &&
    conv.assignedUserId &&
    conv.assignedUserId !== actor.userId
  ) {
    throw new AppError("forbidden", "Esse contato já está sendo atendido por outra pessoa.");
  }
  await db
    .update(conversations)
    .set({
      status: "open",
      ...(conv?.assignedUserId || actor.isMaster ? {} : { assignedUserId: actor.userId }),
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversation.id));
  await notifyOrg(db, { o: organizationId, t: "conversation", c: conversation.id });
  return conversation.id;
}

/** Conexões que a pessoa pode usar para iniciar conversa. */
export async function listUsableConnections(db: Database, organizationId: string) {
  return db
    .select({
      id: whatsappConnections.id,
      name: whatsappConnections.name,
      phone: whatsappConnections.phone,
      status: whatsappConnections.status,
    })
    .from(whatsappConnections)
    .where(and(eq(whatsappConnections.organizationId, organizationId), eq(whatsappConnections.active, true)))
    .orderBy(whatsappConnections.createdAt);
}

export async function renameContact(
  db: Database,
  actor: ActorU,
  organizationId: string,
  conversationId: string,
  name: string,
) {
  const c = await getConversation(db, actor, organizationId, conversationId);
  const clean = name.trim().slice(0, 80) || null;
  await db.update(contacts).set({ name: clean, updatedAt: new Date() }).where(eq(contacts.id, c.contactId));
  await notifyOrg(db, { o: organizationId, t: "conversation", c: conversationId });
}

/** Mensagem enviada pelo agente de IA (não assume a conversa nem pausa a IA). */
export async function sendAiMessage(
  db: Database,
  evo: EvolutionApi,
  organizationId: string,
  conversationId: string,
  text: string,
  opts: {
    image?: { name: string; mime: string; data: Buffer };
    /** Qualquer mídia (foto, vídeo, áudio de voz, documento). */
    media?: { name: string; mime: string; data: Buffer };
    /** Envio automático (follow-up, lembrete): conta no limite anti-bloqueio. */
    automation?: string;
    /** Mostra "digitando..." antes, proporcional ao tamanho do texto. */
    typing?: boolean;
    /** Envio em nome de uma pessoa (campanha): não marca como IA. */
    byUserId?: string;
  } = {},
) {
  const image = opts.media ?? opts.image;
  text = fillDayPeriod(text);
  const conv = await db.query.conversations.findFirst({
    where: and(eq(conversations.id, conversationId), eq(conversations.organizationId, organizationId)),
  });
  if (!conv) throw new AppError("not_found", "Conversa não encontrada.");
  const connection = await db.query.whatsappConnections.findFirst({
    where: eq(whatsappConnections.id, conv.connectionId),
  });
  const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, conv.contactId) });
  if (!connection || !contact || !connection.active || connection.status !== "open")
    throw new AppError("validation", "Conexão indisponível para a IA responder.");
  const type: MessageType = image ? kindOf(image.mime) : "text";
  const [msg] = await db
    .insert(messages)
    .values({
      organizationId,
      conversationId,
      connectionId: connection.id,
      direction: "out",
      type,
      body: text || null,
      mediaMime: image?.mime ?? null,
      mediaName: image?.name ?? null,
      status: "pending",
      sentByAi: !opts.byUserId,
      sentByUserId: opts.byUserId ?? null,
      automation: opts.automation ?? null,
    })
    .returning();
  if (!msg) throw new Error("Falha ao gravar mensagem");
  if (image)
    await db
      .insert(messageMedia)
      .values({ messageId: msg.id, mime: image.mime, fileName: image.name, data: image.data })
      .onConflictDoNothing();
  await db
    .update(conversations)
    .set({
      lastMessageAt: msg.sentAt,
      lastMessagePreview: previewOf(type, text || null),
      lastMessageFromMe: true,
      updatedAt: new Date(),
    })
    .where(eq(conversations.id, conversationId));
  await notifyOrg(db, { o: organizationId, t: "message", c: conversationId });
  await deliver(db, evo, organizationId, msg.id, connection.instanceName, jidToTarget(contact.waJid), {
    type,
    text: text || null,
    file: image,
    delay: opts.typing && !image ? Math.min(6000, 1000 + text.length * 25) : undefined,
  });
  return msg.id;
}

/** Nota interna na conversa: só a equipe vê; não vai para o WhatsApp nem para a IA. */
export async function addNote(
  db: Database,
  actor: ActorU,
  organizationId: string,
  conversationId: string,
  text: string,
) {
  const conv = await getConversation(db, actor, organizationId, conversationId);
  const body = text.trim();
  if (!body) throw new AppError("validation", "Escreva a nota.");
  if (body.length > 4000) throw new AppError("validation", "Nota longa demais (máximo 4000 caracteres).");
  const [m] = await db
    .insert(messages)
    .values({
      organizationId,
      conversationId: conv.id,
      connectionId: conv.connectionId,
      direction: "out",
      type: "text",
      body,
      status: "sent",
      internal: true,
      sentByUserId: actor.userId,
    })
    .returning({ id: messages.id });
  await notifyOrg(db, { o: organizationId, t: "message", c: conv.id });
  return m?.id ?? null;
}

/**
 * Transcreve um áudio (e guarda). Com actor, confere a permissão de ver a conversa.
 * Devolve o texto ou null se não for áudio.
 */
export async function transcribeMessage(
  db: Database,
  evo: EvolutionApi,
  stt: Transcriber,
  organizationId: string,
  messageId: string,
  actor: ActorU | null = null,
) {
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) throw new AppError("not_found", "Mensagem não encontrada.");
  const msg = await db.query.messages.findFirst({
    where: and(eq(messages.id, messageId), eq(messages.organizationId, organizationId)),
  });
  if (!msg) throw new AppError("not_found", "Mensagem não encontrada.");
  if (actor) await getConversation(db, actor, organizationId, msg.conversationId);
  if (msg.type !== "audio") return null;
  if (msg.transcript) return msg.transcript;
  const media = await loadMessageMedia(db, evo, msg);
  const text = (await stt.transcribe(media.data, media.mime, media.fileName ?? "audio.ogg"))
    .trim()
    .slice(0, 8000);
  await db
    .update(messages)
    .set({ transcript: text || "(áudio sem fala)" })
    .where(eq(messages.id, msg.id));
  await notifyOrg(db, { o: organizationId, t: "message", c: msg.conversationId });
  return text || "(áudio sem fala)";
}

async function ownMessage(db: Database, actor: ActorU, organizationId: string, messageId: string) {
  if (!/^[0-9a-f-]{36}$/i.test(messageId)) throw new AppError("not_found", "Mensagem não encontrada.");
  const msg = await db.query.messages.findFirst({
    where: and(eq(messages.id, messageId), eq(messages.organizationId, organizationId)),
  });
  if (!msg) throw new AppError("not_found", "Mensagem não encontrada.");
  const conv = await getConversation(db, actor, organizationId, msg.conversationId);
  if (!modifiable(actor, msg))
    throw new AppError("forbidden", "Só dá para mexer em mensagens enviadas por você.");
  const connection = await db.query.whatsappConnections.findFirst({
    where: eq(whatsappConnections.id, msg.connectionId),
  });
  const contact = await db.query.contacts.findFirst({ where: eq(contacts.id, conv.contactId) });
  if (!connection || !contact || connection.status !== "open")
    throw new AppError("validation", "A conexão de WhatsApp está desconectada.");
  return { msg, connection, contact };
}

/** Edita uma mensagem de texto enviada (até 15 minutos, como no WhatsApp). */
export async function editMessage(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  messageId: string,
  text: string,
) {
  const { msg, connection, contact } = await ownMessage(db, actor, organizationId, messageId);
  const body = text.trim();
  if (!body) throw new AppError("validation", "Escreva a mensagem.");
  if (body.length > 4096) throw new AppError("validation", "Mensagem longa demais.");
  if (msg.type !== "text" || Date.now() - msg.sentAt.getTime() > EDIT_WINDOW_MS)
    throw new AppError("validation", "Só dá para editar texto até 15 minutos depois de enviar.");
  try {
    await evo.editText(connection.instanceName, contact.waJid, msg.externalId ?? "", body);
  } catch (e) {
    throw new AppError("integration", `O WhatsApp não aceitou a edição: ${(e as Error).message}`);
  }
  await db.update(messages).set({ body, editedAt: new Date() }).where(eq(messages.id, msg.id));
  await notifyOrg(db, { o: organizationId, t: "message", c: msg.conversationId });
}

/** Apaga para todos uma mensagem enviada (até 48 horas). Fica registrada no CRM como apagada. */
export async function deleteMessage(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  messageId: string,
) {
  const { msg, connection, contact } = await ownMessage(db, actor, organizationId, messageId);
  if (Date.now() - msg.sentAt.getTime() > DELETE_WINDOW_MS)
    throw new AppError("validation", "O WhatsApp só deixa apagar para todos até 48 horas depois.");
  try {
    await evo.deleteForEveryone(connection.instanceName, contact.waJid, msg.externalId ?? "");
  } catch (e) {
    throw new AppError("integration", `O WhatsApp não aceitou apagar: ${(e as Error).message}`);
  }
  await db.update(messages).set({ deletedAt: new Date() }).where(eq(messages.id, msg.id));
  await notifyOrg(db, { o: organizationId, t: "message", c: msg.conversationId });
}

/**
 * Arquiva a conversa no WhatsApp do celular (e fecha no CRM), para tirar da lista os clientes
 * que não vão comprar. Se o cliente mandar mensagem de novo, o WhatsApp desarquiva sozinho.
 */
export async function archiveConversation(
  db: Database,
  evo: EvolutionApi,
  actor: ActorU,
  organizationId: string,
  conversationId: string,
) {
  const { conv, connection, contact } = await loadSendContext(db, actor, organizationId, conversationId);
  const last = await db.query.messages.findFirst({
    where: and(eq(messages.conversationId, conv.id), isNotNull(messages.externalId)),
    orderBy: desc(messages.sentAt),
  });
  if (!last?.externalId)
    throw new AppError("validation", "Essa conversa não tem mensagem do WhatsApp para arquivar.");
  try {
    await evo.archiveChat(
      connection.instanceName,
      contact.waJid,
      { externalId: last.externalId, fromMe: last.direction === "out" },
      true,
    );
  } catch (e) {
    throw new AppError("integration", `O WhatsApp não aceitou arquivar: ${(e as Error).message}`);
  }
  if (conv.status !== "closed") await setConversationStatus(db, actor, organizationId, conv.id, "closed");
}
