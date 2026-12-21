import { contacts, conversations, deals, notificationOutbox, whatsappConnections } from "@crm/db";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptInvitation,
  createDeal,
  createOrganization,
  sendMorningDigests,
  setMyPhone,
} from "../src/index.js";
import { createMaster, db, resetDb } from "./helpers.js";

beforeEach(resetDb);

// Segunda-feira, 22/12/2026. Brasília = UTC-3.
const at = (hhmm: string, day = "2026-12-22") => new Date(`${day}T${hhmm}:00-03:00`);

async function setup() {
  const master = await createMaster();
  const { organization: org, invite } = await createOrganization(
    db,
    { isMaster: true, role: null, userId: master.id },
    { name: "Loja Resumo", adminEmail: "admin@resumo.com", adminName: "Gustavo Lima" },
  );
  const a = await acceptInvitation(db, { token: invite.token, name: "Gustavo Lima", password: "admin1234" });
  const admin = { isMaster: false, role: "admin" as const, userId: a.userId };
  const [conn] = await db
    .insert(whatsappConnections)
    .values({
      organizationId: org.id,
      name: "Loja",
      instanceName: "crm_resumo_x1",
      status: "open",
      webhookTokenHash: "x",
    })
    .returning();
  return { org, admin, conn: conn! };
}

describe("resumo da manhã", () => {
  it("manda follow ups do dia e clientes esperando, uma vez por dia, de segunda a sábado a partir das 8h", async () => {
    const { org, admin, conn } = await setup();
    await setMyPhone(db, admin.userId, "48988887777");
    const d1 = await createDeal(db, admin, org.id, {
      phone: "48 99800-1001",
      title: "Maria",
      interest: "Kwid 2021",
    });
    const d2 = await createDeal(db, admin, org.id, { phone: "48 99800-1002", title: "João" });
    await createDeal(db, admin, org.id, { phone: "48 99800-1003", title: "Sem follow up" });
    await db
      .update(deals)
      .set({ assignedUserId: admin.userId, followUpOn: "2026-12-18" })
      .where(eq(deals.id, d1));
    await db.update(deals).set({ assignedUserId: admin.userId, followUpDaily: true }).where(eq(deals.id, d2));
    const [ct] = await db.select().from(contacts).where(eq(contacts.phone, "5548998001003"));
    await db.insert(conversations).values({
      organizationId: org.id,
      connectionId: conn.id,
      contactId: ct!.id,
      assignedUserId: admin.userId,
      lastMessageAt: at("08:00", "2026-12-20"),
      lastMessageFromMe: false,
    });

    expect(await sendMorningDigests(db, "https://crm.exemplo.com", at("07:50"))).toBe(0);
    expect(await sendMorningDigests(db, "https://crm.exemplo.com", at("08:05"))).toBe(1);
    expect(await sendMorningDigests(db, "https://crm.exemplo.com", at("08:30"))).toBe(0);
    const [msg] = await db.select().from(notificationOutbox);
    expect(msg?.toPhone).toBe("5548988887777");
    expect(msg?.body).toContain("Bom dia, Gustavo.");
    expect(msg?.body).toContain("*Follow up de hoje (2)*");
    expect(msg?.body).toContain("Maria · Kwid 2021 (atrasado desde 18/12)");
    expect(msg?.body).toContain("João (diário)");
    expect(msg?.body).toContain("*Esperando sua resposta (1)*");
    expect(msg?.body).toContain("há 2 dias");
    expect(msg?.body).toContain("https://crm.exemplo.com/crm");

    // Domingo não manda.
    expect(await sendMorningDigests(db, "https://crm.exemplo.com", at("09:00", "2026-12-27"))).toBe(0);
    // Dia seguinte manda de novo.
    expect(await sendMorningDigests(db, "https://crm.exemplo.com", at("08:10", "2026-12-23"))).toBe(1);
  });

  it("não manda para quem não tem celular nem nada para fazer, nem sem WhatsApp conectado", async () => {
    const { org, admin, conn } = await setup();
    const d1 = await createDeal(db, admin, org.id, { phone: "48 99800-2001", title: "Ana" });
    await db.update(deals).set({ assignedUserId: admin.userId, followUpDaily: true }).where(eq(deals.id, d1));
    expect(await sendMorningDigests(db, "https://x", at("08:05"))).toBe(0); // sem celular
    await setMyPhone(db, admin.userId, "48988887777");
    await db.update(whatsappConnections).set({ status: "close" }).where(eq(whatsappConnections.id, conn.id));
    expect(await sendMorningDigests(db, "https://x", at("08:05", "2026-12-23"))).toBe(0); // sem WhatsApp
    await db.update(whatsappConnections).set({ status: "open" }).where(eq(whatsappConnections.id, conn.id));
    expect(await sendMorningDigests(db, "https://x", at("08:20", "2026-12-23"))).toBe(1); // tenta de novo
  });
});
