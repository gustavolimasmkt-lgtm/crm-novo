import {
  absorbConnection,
  historyStatus,
  isAppError,
  refreshConnection,
  startHistoryImport,
} from "@crm/core";
import { getDb } from "@crm/db";
import { getEvolution } from "@/lib/evolution";
import { currentSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Estado atual da conexão (e QR code, se ainda não conectou). Usado pela tela enquanto aguarda a leitura. */
export async function GET(_: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await currentSession();
  if (!ctx?.organization) return Response.json({ error: "Faça login." }, { status: 401 });
  const { id } = await params;
  try {
    const c = await refreshConnection(
      getDb(),
      getEvolution(),
      { isMaster: ctx.user.isMaster, role: ctx.role },
      ctx.organization.id,
      id,
    );
    return Response.json(c, { headers: { "cache-control": "no-store" } });
  } catch (e) {
    if (isAppError(e)) {
      const status = e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 502;
      return Response.json({ error: e.message }, { status });
    }
    console.error(e);
    return Response.json({ error: "Erro ao consultar a conexão." }, { status: 500 });
  }
}

/**
 * absorver: traz para esta conexão as conversas de uma conexão antiga do mesmo número.
 * historico: começa a importar o histórico guardado na Evolution (segue em segundo plano).
 * historico_status: como está a importação.
 */
export async function POST(req: Request, { params }: { params: Promise<{ id: string }> }) {
  const ctx = await currentSession();
  if (!ctx?.organization) return Response.json({ error: "Faça login." }, { status: 401 });
  const { id } = await params;
  const b = (await req.json().catch(() => ({}))) as { action?: string };
  const actor = { isMaster: ctx.user.isMaster, role: ctx.role, userId: ctx.user.id };
  if (b.action === "historico" || b.action === "historico_status") {
    if (!ctx.user.isMaster && ctx.role !== "admin")
      return Response.json({ error: "Só administradores gerenciam conexões de WhatsApp." }, { status: 403 });
    try {
      if (b.action === "historico") {
        const { job } = await startHistoryImport(getDb(), getEvolution(), actor, ctx.organization.id, id);
        return Response.json({ ok: true, job });
      }
      return Response.json(
        { ok: true, job: await historyStatus(getDb(), ctx.organization.id, id) },
        { headers: { "cache-control": "no-store" } },
      );
    } catch (e) {
      if (isAppError(e)) {
        const status = e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400;
        return Response.json({ error: e.message }, { status });
      }
      console.error(e);
      return Response.json({ error: "Erro ao importar o histórico." }, { status: 500 });
    }
  }
  if (b.action !== "absorver") return Response.json({ error: "Ação desconhecida." }, { status: 400 });
  try {
    const r = await absorbConnection(
      getDb(),
      { isMaster: ctx.user.isMaster, role: ctx.role },
      ctx.organization.id,
      id,
    );
    return Response.json({ ok: true, ...r });
  } catch (e) {
    if (isAppError(e)) {
      const status = e.code === "forbidden" ? 403 : e.code === "not_found" ? 404 : 400;
      return Response.json({ error: e.message }, { status });
    }
    console.error(e);
    return Response.json({ error: "Erro ao juntar as conexões." }, { status: 500 });
  }
}
