import {
  getVapidKeys,
  isAppError,
  removePushSubscription,
  savePushSubscription,
  sendTestPush,
} from "@crm/core";
import { getDb } from "@crm/db";
import { currentSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Chave pública para o aparelho se inscrever nos avisos. */
export async function GET() {
  const ctx = await currentSession();
  if (!ctx) return Response.json({ error: "Faça login." }, { status: 401 });
  const { publicKey } = await getVapidKeys(getDb());
  return Response.json({ publicKey }, { headers: { "cache-control": "no-store" } });
}

/** Liga os avisos neste aparelho ({ subscription }) ou manda um aviso de teste ({ action: "teste" }). */
export async function POST(req: Request) {
  const ctx = await currentSession();
  if (!ctx) return Response.json({ error: "Faça login." }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { action?: string; subscription?: unknown };
  try {
    if (b.action === "teste") {
      await sendTestPush(getDb(), ctx.user.id);
      return Response.json({ ok: true });
    }
    await savePushSubscription(getDb(), ctx.user.id, b.subscription, req.headers.get("user-agent"));
    return Response.json({ ok: true });
  } catch (e) {
    if (isAppError(e)) return Response.json({ error: e.message }, { status: 400 });
    console.error(e);
    return Response.json({ error: "Não foi possível ligar os avisos." }, { status: 500 });
  }
}

/** Desliga os avisos neste aparelho. */
export async function DELETE(req: Request) {
  const ctx = await currentSession();
  if (!ctx) return Response.json({ error: "Faça login." }, { status: 401 });
  const b = (await req.json().catch(() => ({}))) as { endpoint?: string };
  if (b.endpoint) await removePushSubscription(getDb(), ctx.user.id, b.endpoint);
  return Response.json({ ok: true });
}
