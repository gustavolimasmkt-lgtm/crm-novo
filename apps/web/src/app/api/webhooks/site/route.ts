import { timingSafeEqual } from "node:crypto";
import { AppError, ingestSiteLead } from "@crm/core";
import { getDb, organizations } from "@crm/db";
import { eq, or, sql } from "drizzle-orm";
import { z } from "zod";

export const dynamic = "force-dynamic";

const Body = z.object({
  name: z.string().max(200).default(""),
  phone: z.string().min(8).max(30),
  kind: z.string().min(2).max(60),
  interest: z.string().max(200).nullish(),
  note: z.string().max(4000).default(""),
  valueCents: z.number().int().min(0).max(10_000_000_000).optional(),
  externalId: z.string().min(1).max(120),
  extra: z.record(z.string().max(1000)).optional(),
});

function tokenOk(req: Request) {
  const expected = process.env.SITE_LEADS_TOKEN ?? "";
  const got = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  if (expected.length < 24 || got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

/** Leads dos formulários do site da loja (Car Hunter, Venda seu carro). Segredo no cabeçalho Authorization. */
export async function POST(req: Request) {
  if (!tokenOk(req)) return Response.json({ ok: false }, { status: 401 });
  let parsed: z.infer<typeof Body>;
  try {
    parsed = Body.parse(await req.json());
  } catch {
    return Response.json({ ok: false, error: "dados inválidos" }, { status: 400 });
  }
  // Empresa que recebe os leads: SITE_LEADS_ORG com o id, o slug ou o nome da empresa no CRM.
  const ref = (process.env.SITE_LEADS_ORG ?? "").trim();
  if (!ref) return Response.json({ ok: false, error: "SITE_LEADS_ORG não configurada" }, { status: 500 });
  try {
    const db = getDb();
    const uuid = /^[0-9a-f-]{36}$/i.test(ref);
    const [org] = await db
      .select({ id: organizations.id })
      .from(organizations)
      .where(
        uuid
          ? eq(organizations.id, ref)
          : or(eq(organizations.slug, ref), sql`lower(${organizations.name}) = lower(${ref})`),
      )
      .limit(2);
    if (!org) return Response.json({ ok: false, error: "empresa não encontrada" }, { status: 500 });
    const r = await ingestSiteLead(db, org.id, parsed);
    return Response.json({ ok: true, ...r });
  } catch (e) {
    if (e instanceof AppError) return Response.json({ ok: false, error: e.message }, { status: 400 });
    console.error("[webhook site]", e);
    return Response.json({ ok: false }, { status: 500 });
  }
}
