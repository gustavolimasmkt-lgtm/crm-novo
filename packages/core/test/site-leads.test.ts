import { dealEvents, deals, notificationOutbox, users } from "@crm/db";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import { acceptInvitation, createOrganization, ingestSiteLead } from "../src/index.js";
import { createMaster, db, resetDb } from "./helpers.js";

beforeEach(resetDb);

async function setup() {
  const master = await createMaster();
  const { organization: org, invite } = await createOrganization(
    db,
    { isMaster: true, role: null, userId: master.id },
    { name: "Loja Site", adminEmail: "admin@site.com", adminName: "Admin" },
  );
  const a = await acceptInvitation(db, { token: invite.token, name: "Admin", password: "admin1234" });
  await db.update(users).set({ phone: "5548999990000" }).where(eq(users.id, a.userId));
  return { org, adminId: a.userId };
}

const lead = {
  name: "Maria Souza",
  phone: "48991234567",
  kind: "Car Hunter",
  interest: "Corolla",
  note: "Procura Corolla 2020 a 2023, até R$ 120.000",
  externalId: "carhunter-1",
};

describe("lead do site", () => {
  it("cria negociação com origem Site, anotação, etiqueta e aviso ao admin", async () => {
    const { org } = await setup();
    const r = await ingestSiteLead(db, org.id, lead);
    expect(r.created).toBe(true);
    const d = await db.query.deals.findFirst({ where: eq(deals.id, r.dealId) });
    expect(d?.title).toBe("Maria Souza · Car Hunter");
    expect(d?.interest).toBe("Corolla");
    expect(d?.extra?.["ID de origem"]).toBe("site:carhunter-1");
    const src = await db.query.dealSources.findFirst({ where: (s, { eq }) => eq(s.id, d?.sourceId ?? "") });
    expect(src?.key).toBe("site");
    const evs = await db.select().from(dealEvents).where(eq(dealEvents.dealId, r.dealId));
    expect(evs.map((e) => e.type).sort()).toEqual(["created", "note"]);
    const out = await db.select().from(notificationOutbox);
    expect(out).toHaveLength(1);
    expect(out[0]?.toPhone).toBe("5548999990000");
    expect(out[0]?.body).toContain("CAR HUNTER");
  });

  it("não duplica o mesmo pedido e anota um segundo pedido na negociação aberta", async () => {
    const { org } = await setup();
    const r1 = await ingestSiteLead(db, org.id, lead);
    const r2 = await ingestSiteLead(db, org.id, lead);
    expect(r2.duplicate).toBe(true);
    expect(r2.dealId).toBe(r1.dealId);
    const r3 = await ingestSiteLead(db, org.id, {
      ...lead,
      kind: "Venda seu carro",
      externalId: "oferta-9",
      note: "Oferece Gol 2018",
    });
    expect(r3.created).toBe(false);
    expect(r3.dealId).toBe(r1.dealId);
    expect(await db.select().from(deals)).toHaveLength(1);
    const notes = await db.select().from(dealEvents).where(eq(dealEvents.type, "note"));
    expect(notes).toHaveLength(2);
  });

  it("recusa telefone inválido", async () => {
    const { org } = await setup();
    await expect(ingestSiteLead(db, org.id, { ...lead, phone: "123" })).rejects.toThrow();
  });
});
