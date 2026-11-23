import { campaigns, flows, whatsappConnections } from "@crm/db";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  acceptInvitation,
  createCampaign,
  createConnection,
  createDeal,
  createEvolutionClient,
  createInvitation,
  createOrganization,
  deleteTags,
  getDeal,
  listTags,
  listTagsWithUsage,
  mergeTags,
  refreshConnection,
  saveFlow,
  saveTag,
  setDealTags,
  setFlowActive,
} from "../src/index.js";
import { type FakeEvolution, startFakeEvolution } from "../src/testing/fake-evolution.js";
import { createMaster, db, resetDb } from "./helpers.js";

let fake: FakeEvolution;
let evo: ReturnType<typeof createEvolutionClient>;
beforeAll(async () => {
  fake = await startFakeEvolution();
  evo = createEvolutionClient({ baseUrl: fake.url, apiKey: fake.apiKey });
});
afterAll(() => fake.close());
beforeEach(resetDb);

async function setup() {
  const master = await createMaster();
  const { organization: org, invite } = await createOrganization(
    db,
    { isMaster: true, role: null, userId: master.id },
    { name: "Loja Etiquetas", adminEmail: "admin@tag.com", adminName: "Admin" },
  );
  const a = await acceptInvitation(db, { token: invite.token, name: "Admin", password: "admin1234" });
  const admin = { isMaster: false, role: "admin" as const, userId: a.userId };
  const inv = await createInvitation(db, admin, org.id, { email: "v@tag.com", role: "seller" });
  const v = await acceptInvitation(db, { token: inv.token, name: "Vendedor", password: "senha1234" });
  const seller = { isMaster: false, role: "seller" as const, userId: v.userId };
  const conn = await createConnection(db, evo, admin, org.id, { name: "Loja" }, "https://crm.exemplo.com");
  const row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, conn.id) });
  await fake.scan(row?.instanceName ?? "");
  await refreshConnection(db, evo, admin, org.id, conn.id);
  return { org, admin, seller, connId: conn.id };
}

const tagId = async (orgId: string, name: string) =>
  (await listTags(db, orgId)).find((t) => t.name === name)?.id ?? "";

describe("etiquetas", () => {
  it("mostra o uso, junta repetidas (negociações, fluxo e campanha vão junto) e apaga", async () => {
    const { org, admin, seller, connId } = await setup();
    const d1 = await createDeal(db, admin, org.id, { phone: "48 99000-0001" });
    const d2 = await createDeal(db, admin, org.id, { phone: "48 99000-0002" });
    const d3 = await createDeal(db, admin, org.id, { phone: "48 99000-0003" });
    await setDealTags(db, admin, org.id, d1, ["Feirão", "Lead quente"]);
    await setDealTags(db, admin, org.id, d2, ["FEIRAO 2"]);
    await setDealTags(db, admin, org.id, d3, ["Feirão", "FEIRAO 2"]);
    await saveTag(db, admin, org.id, { name: "Sem uso" });
    const feirao = await tagId(org.id, "Feirão");
    const feirao2 = await tagId(org.id, "FEIRAO 2");
    const semUso = await tagId(org.id, "Sem uso");

    const fid = await saveFlow(db, admin, org.id, null, {
      name: "Feirão 2",
      trigger: "tag_added",
      triggerTagId: feirao2,
      steps: [{ type: "message", text: "Oi {nome}" }],
    });
    await setFlowActive(db, admin, org.id, fid ?? "", true);
    const cid = await createCampaign(db, admin, org.id, {
      name: "Campanha feirão",
      connectionId: connId,
      body: "Oi {nome}",
      optOutFooter: true,
      filter: { stageIds: [], tagIds: [feirao2, feirao], lastContactDays: null },
      startAt: new Date(Date.now() + 86_400_000).toISOString(),
    });

    const usage = await listTagsWithUsage(db, org.id);
    expect(usage.find((t) => t.id === feirao)).toMatchObject({ deals: 2, openDeals: 2, campaigns: 1 });
    expect(usage.find((t) => t.id === feirao2)).toMatchObject({
      deals: 2,
      flows: [{ name: "Feirão 2", active: true }],
    });
    expect(usage.find((t) => t.id === semUso)).toMatchObject({ deals: 0, flows: [], campaigns: 0 });

    // Só gestor/admin organiza.
    await expect(mergeTags(db, seller, org.id, [feirao2], feirao)).rejects.toThrow(/administradores/);
    await expect(deleteTags(db, seller, org.id, [semUso])).rejects.toThrow(/administradores/);

    // Juntar "FEIRAO 2" em "Feirão": as negociações ficam com Feirão, sem duplicar.
    expect(await mergeTags(db, admin, org.id, [feirao2], feirao)).toMatchObject({ merged: 1 });
    expect((await getDeal(db, admin, org.id, d2)).tags.map((t) => t.name)).toEqual(["Feirão"]);
    expect((await getDeal(db, admin, org.id, d3)).tags.map((t) => t.name)).toEqual(["Feirão"]);
    const flow = await db.query.flows.findFirst({ where: eq(flows.id, fid ?? "") });
    expect(flow).toMatchObject({ triggerTagId: feirao, active: true });
    const camp = await db.query.campaigns.findFirst({ where: eq(campaigns.id, cid) });
    expect(camp?.filter.tagIds).toEqual([feirao]);
    expect((await listTagsWithUsage(db, org.id)).find((t) => t.id === feirao)?.deals).toBe(3);

    // Apagar: some das negociações e da campanha; o fluxo que dependia dela é desligado.
    expect(await deleteTags(db, admin, org.id, [feirao, semUso])).toEqual({ deleted: 2, flowsOff: 1 });
    expect((await getDeal(db, admin, org.id, d1)).tags.map((t) => t.name)).toEqual(["Lead quente"]);
    expect(await db.query.flows.findFirst({ where: eq(flows.id, fid ?? "") })).toMatchObject({
      active: false,
      triggerTagId: null,
    });
    expect((await db.query.campaigns.findFirst({ where: eq(campaigns.id, cid) }))?.filter.tagIds).toEqual([]);
    expect((await listTags(db, org.id)).map((t) => t.name)).toEqual(["Lead quente"]);
  });

  it("não mexe em etiquetas de outra empresa", async () => {
    const { org, admin } = await setup();
    await saveTag(db, admin, org.id, { name: "Minha" });
    const minha = await tagId(org.id, "Minha");
    expect(await deleteTags(db, admin, "00000000-0000-0000-0000-000000000000", [minha])).toEqual({
      deleted: 0,
      flowsOff: 0,
    });
    await expect(
      mergeTags(db, admin, "00000000-0000-0000-0000-000000000000", [minha], minha),
    ).rejects.toThrow();
    expect(await listTags(db, org.id)).toHaveLength(1);
  });
});
