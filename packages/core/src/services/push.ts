import { appSettings, type Database, memberships, pushSubscriptions } from "@crm/db";
import { and, eq, inArray } from "drizzle-orm";
import webpush from "web-push";
import { z } from "zod";
import { AppError } from "./errors.js";

/**
 * Avisos no celular (Web Push). As chaves do servidor são geradas na primeira vez e ficam no banco,
 * então não há segredo para configurar. No iPhone só funciona com o CRM adicionado à Tela de Início.
 */

type Vapid = { publicKey: string; privateKey: string };
const VAPID_KEY = "vapid";
const SUBJECT = "mailto:avisos@crm.local";

let cached: Vapid | null = null;
export async function getVapidKeys(db: Database): Promise<Vapid> {
  if (cached) return cached;
  const row = await db.query.appSettings.findFirst({ where: eq(appSettings.key, VAPID_KEY) });
  if (row) {
    cached = row.value as Vapid;
    return cached;
  }
  const keys = webpush.generateVAPIDKeys();
  // Dois servidores subindo juntos: fica a que gravou primeiro.
  await db.insert(appSettings).values({ key: VAPID_KEY, value: keys }).onConflictDoNothing();
  const saved = await db.query.appSettings.findFirst({ where: eq(appSettings.key, VAPID_KEY) });
  cached = (saved?.value as Vapid) ?? keys;
  return cached;
}

export const pushSubscriptionInput = z.object({
  endpoint: z.string().url().max(1000),
  keys: z.object({ p256dh: z.string().min(10).max(200), auth: z.string().min(8).max(100) }),
});

export async function savePushSubscription(
  db: Database,
  userId: string,
  raw: unknown,
  userAgent: string | null,
) {
  const p = pushSubscriptionInput.safeParse(raw);
  if (!p.success) throw new AppError("validation", "Este aparelho não aceitou os avisos.");
  await db
    .insert(pushSubscriptions)
    .values({
      userId,
      endpoint: p.data.endpoint,
      p256dh: p.data.keys.p256dh,
      auth: p.data.keys.auth,
      userAgent: userAgent?.slice(0, 300) ?? null,
    })
    .onConflictDoUpdate({
      target: pushSubscriptions.endpoint,
      set: { userId, p256dh: p.data.keys.p256dh, auth: p.data.keys.auth },
    });
}

export async function removePushSubscription(db: Database, userId: string, endpoint: string) {
  await db
    .delete(pushSubscriptions)
    .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpoint, endpoint)));
}

export type PushMessage = { title: string; body: string; url?: string; tag?: string };
export type PushSender = (
  sub: { endpoint: string; keys: { p256dh: string; auth: string } },
  payload: string,
  vapid: Vapid,
) => Promise<void>;

const defaultSender: PushSender = async (sub, payload, vapid) => {
  await webpush.sendNotification(sub, payload, {
    TTL: 3600,
    urgency: "high",
    vapidDetails: { subject: SUBJECT, publicKey: vapid.publicKey, privateKey: vapid.privateKey },
  });
};
let sender: PushSender = defaultSender;
/** Testes trocam o envio de verdade por um falso. */
export function setPushSender(s: PushSender | null) {
  sender = s ?? defaultSender;
}

/** Manda o aviso para todos os aparelhos dessas pessoas. Aparelho que não existe mais sai da lista. */
export async function sendPush(db: Database, userIds: string[], msg: PushMessage) {
  if (!userIds.length) return { sent: 0, removed: 0 };
  const subs = await db.select().from(pushSubscriptions).where(inArray(pushSubscriptions.userId, userIds));
  if (!subs.length) return { sent: 0, removed: 0 };
  const vapid = await getVapidKeys(db);
  const payload = JSON.stringify(msg);
  let sent = 0;
  let removed = 0;
  for (const s of subs) {
    try {
      await sender({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, vapid);
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number })?.statusCode;
      if (code === 404 || code === 410) {
        await db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, s.id));
        removed++;
      } else console.error("[aviso no celular]", (e as Error)?.message);
    }
  }
  return { sent, removed };
}

/** Administradores e gestores da empresa (quem cuida das conexões). */
export async function managersOf(db: Database, organizationId: string) {
  const rows = await db
    .select({ userId: memberships.userId })
    .from(memberships)
    .where(
      and(
        eq(memberships.organizationId, organizationId),
        eq(memberships.active, true),
        inArray(memberships.role, ["admin", "manager"]),
      ),
    );
  return rows.map((r) => r.userId);
}

/** Aviso de teste para os aparelhos da própria pessoa. */
export async function sendTestPush(db: Database, userId: string) {
  const r = await sendPush(db, [userId], {
    title: "Avisos ligados",
    body: "Este aparelho vai avisar se o WhatsApp da loja cair.",
    url: "/conexoes",
    tag: "teste",
  });
  if (!r.sent)
    throw new AppError("validation", "Nenhum aparelho com avisos ligados. Ative de novo neste aparelho.");
  return r;
}
