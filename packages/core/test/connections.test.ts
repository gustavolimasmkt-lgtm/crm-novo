import {
  contacts,
  conversations,
  deals,
  evolutionLeftovers,
  messages,
  webhookEvents,
  whatsappConnections,
} from "@crm/db";
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  absorbSamePhoneConnections,
  acceptInvitation,
  cleanupEvolutionLeftovers,
  createConnection,
  createEvolutionClient,
  createInvitation,
  createOrganization,
  deleteConnection,
  disconnectConnection,
  EvolutionError,
  formatPhone,
  handleEvolutionWebhook,
  jidToPhone,
  listConnections,
  refreshConnection,
  setConnectionActive,
  startHistoryImport,
  updateOrganizationLimits,
} from "../src/index.js";
import { type FakeEvolution, startFakeEvolution } from "../src/testing/fake-evolution.js";
import { createMaster, db, resetDb } from "./helpers.js";

let fake: FakeEvolution;
let evo: ReturnType<typeof createEvolutionClient>;
const BASE = "https://crm.exemplo.com";

beforeAll(async () => {
  fake = await startFakeEvolution();
  evo = createEvolutionClient({ baseUrl: fake.url, apiKey: fake.apiKey });
});
afterAll(() => fake.close());
beforeEach(async () => {
  await resetDb();
  fake.calls.length = 0;
  for (const k of [...fake.instances.keys()]) if (k !== "GREENCAR") fake.instances.delete(k);
  fake.stored.clear();
  fake.contacts.clear();
  fake.lids.clear();
  fake.sent.length = 0;
});

async function setup(limit = 1) {
  const master = await createMaster();
  const masterActor = { isMaster: true, role: null, userId: master.id };
  const { organization, invite } = await createOrganization(db, masterActor, {
    name: "GreenCar Veículos",
    adminEmail: "admin@greencar.com",
    adminName: "Admin",
    whatsappConnections: limit,
  });
  const admin = await acceptInvitation(db, { token: invite.token, name: "Admin", password: "admin1234" });
  const adminActor = { isMaster: false, role: "admin" as const, userId: admin.userId };
  return { masterActor, adminActor, org: organization };
}

/** Webhook tokens are only known at creation time; read the configured URL from the fake. */
function webhookOf(instanceName: string) {
  const url = new URL(fake.instances.get(instanceName)?.webhook ?? "");
  const id = url.pathname.split("/").at(-1) ?? "";
  return { id, token: url.searchParams.get("t") ?? "" };
}

async function instanceNameOf(id: string) {
  const row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, id) });
  return row?.instanceName ?? "";
}

describe("cliente Evolution", () => {
  it("recusa instâncias sem o prefixo do CRM, sem chamar a Evolution", async () => {
    await expect(evo.logout("GREENCAR")).rejects.toBeInstanceOf(EvolutionError);
    await expect(evo.deleteInstance("GREENCAR")).rejects.toBeInstanceOf(EvolutionError);
    await expect(evo.connectionState("GREENCAR")).rejects.toBeInstanceOf(EvolutionError);
    await expect(evo.fetchInstance("crm_../GREENCAR")).rejects.toBeInstanceOf(EvolutionError);
    expect(fake.calls).toHaveLength(0);
    expect(fake.instances.get("GREENCAR")?.state).toBe("open");
  });

  it("envia a chave no cabeçalho e reporta erro de autenticação", async () => {
    const bad = createEvolutionClient({ baseUrl: fake.url, apiKey: "errada" });
    await expect(bad.createInstance("crm_teste_abc")).rejects.toThrow(/401/);
  });

  it("formata telefones", () => {
    expect(jidToPhone("554896229897@s.whatsapp.net")).toBe("554896229897");
    expect(jidToPhone("5548996743297:12@s.whatsapp.net")).toBe("5548996743297");
    expect(formatPhone("554896229897")).toBe("(48) 9622-9897");
    expect(formatPhone("5548996743297")).toBe("(48) 99674-3297");
    expect(formatPhone("14155550100")).toBe("+14155550100");
  });
});

describe("conexões de WhatsApp", () => {
  it("cria com QR, conecta pela leitura e mostra o número", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    expect(c.status).toBe("pending");
    expect(c.qrCode).toMatch(/^data:image\/png;base64,/);
    const name = await instanceNameOf(c.id);
    expect(name).toMatch(/^crm_greencarveiculos_[a-z0-9]+$/);
    const wh = webhookOf(name);
    expect(wh.id).toBe(c.id);
    expect(fake.instances.get(name)?.webhook).toContain(`${BASE}/api/webhooks/evolution/${c.id}?t=`);

    await fake.scan(name, "5548996743297");
    const r = await refreshConnection(db, evo, adminActor, org.id, c.id);
    expect(r.status).toBe("open");
    expect(r.phone).toBe("5548996743297");
    expect(r.qrCode).toBeNull();
    expect(r.connectedAt).toBeInstanceOf(Date);
  });

  it("respeita o limite do plano e o Master pode aumentar", async () => {
    const { masterActor, adminActor, org } = await setup(1);
    await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    await expect(createConnection(db, evo, adminActor, org.id, { name: "Vendas" }, BASE)).rejects.toThrow(
      /Limite de 1/,
    );
    await expect(
      updateOrganizationLimits(db, adminActor, org.id, { whatsappConnections: 5, aiCreditsMonthly: 1 }),
    ).rejects.toThrow(/Master/);
    await updateOrganizationLimits(db, masterActor, org.id, {
      whatsappConnections: 2,
      aiCreditsMonthly: 50000,
    });
    await createConnection(db, evo, adminActor, org.id, { name: "Vendas" }, BASE);
    const { connections, limit } = await listConnections(db, adminActor, org.id);
    expect(limit).toBe(2);
    expect(connections.map((c) => c.name)).toEqual(["Loja", "Vendas"]);
  });

  it("só administrador (ou Master) gerencia; vendedor não", async () => {
    const { adminActor, org } = await setup();
    const inv = await createInvitation(db, adminActor, org.id, { email: "v@greencar.com", role: "seller" });
    const seller = await acceptInvitation(db, { token: inv.token, name: "Vendedor", password: "venda1234" });
    const sellerActor = { isMaster: false, role: "seller" as const, userId: seller.userId };
    await expect(createConnection(db, evo, sellerActor, org.id, { name: "X" }, BASE)).rejects.toThrow(
      /administradores/,
    );
    await expect(listConnections(db, sellerActor, org.id)).rejects.toThrow(/administradores/);
  });

  it("não enxerga conexão de outra empresa", async () => {
    const { masterActor, adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const other = await createOrganization(db, masterActor, {
      name: "Outra",
      adminEmail: "o@o.com",
      adminName: "Outro Admin",
    });
    await expect(refreshConnection(db, evo, masterActor, other.organization.id, c.id)).rejects.toThrow(
      /não encontrada/,
    );
    await expect(deleteConnection(db, evo, masterActor, other.organization.id, c.id)).rejects.toThrow(
      /não encontrada/,
    );
  });

  it("se a Evolution falhar, não deixa registro nem instância sobrando", async () => {
    const { adminActor, org } = await setup();
    const broken = { ...evo, setWebhook: async () => Promise.reject(new EvolutionError("falhou", 500)) };
    await expect(createConnection(db, broken, adminActor, org.id, { name: "Loja" }, BASE)).rejects.toThrow(
      /Não foi possível criar/,
    );
    expect(await db.select().from(whatsappConnections)).toHaveLength(0);
    expect([...fake.instances.keys()]).toEqual(["GREENCAR"]);
  });

  it("gera QR novo quando o anterior venceu", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    await db
      .update(whatsappConnections)
      .set({ qrUpdatedAt: new Date(Date.now() - 60_000) })
      .where(eq(whatsappConnections.id, c.id));
    const before = fake.calls.filter((x) => x.path.startsWith("/instance/connect/")).length;
    const r = await refreshConnection(db, evo, adminActor, org.id, c.id);
    expect(r.status).toBe("pending");
    expect(r.qrCode).toBeTruthy();
    expect(fake.calls.filter((x) => x.path.startsWith("/instance/connect/")).length).toBe(before + 1);
    // QR ainda válido: não pede outro
    await refreshConnection(db, evo, adminActor, org.id, c.id);
    expect(fake.calls.filter((x) => x.path.startsWith("/instance/connect/")).length).toBe(before + 1);
  });

  it("desconectar, desativar e excluir só afetam a instância do CRM", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const name = await instanceNameOf(c.id);
    await fake.scan(name);
    await refreshConnection(db, evo, adminActor, org.id, c.id);

    await setConnectionActive(db, adminActor, org.id, c.id, false);
    expect((await listConnections(db, adminActor, org.id)).connections[0]?.active).toBe(false);
    expect(fake.instances.get(name)?.state).toBe("open");

    await disconnectConnection(db, evo, adminActor, org.id, c.id);
    expect(fake.instances.get(name)?.state).toBe("close");
    expect((await listConnections(db, adminActor, org.id)).connections[0]?.status).toBe("close");

    await deleteConnection(db, evo, adminActor, org.id, c.id);
    expect(fake.instances.has(name)).toBe(false);
    // Some da tela, mas a linha fica arquivada (o histórico não vai junto).
    expect((await listConnections(db, adminActor, org.id)).connections).toHaveLength(0);
    const [archived] = await db.select().from(whatsappConnections);
    expect(archived?.deletedAt).toBeInstanceOf(Date);
    expect(archived?.active).toBe(false);

    const greencar = fake.instances.get("GREENCAR");
    expect(greencar?.state).toBe("open");
    expect(greencar?.webhook).toBe("https://outro-sistema.example/webhook");
    expect(fake.calls.some((x) => x.path.includes("GREENCAR"))).toBe(false);
  });
});

describe("mesmo número em conexão nova", () => {
  it("traz as conversas só da conexão antiga que caiu, nunca de uma que segue aberta", async () => {
    const { adminActor, org } = await setup(3);
    const open = async (name: string) => {
      const c = await createConnection(db, evo, adminActor, org.id, { name }, BASE);
      await fake.scan(await instanceNameOf(c.id));
      await refreshConnection(db, evo, adminActor, org.id, c.id);
      return c.id;
    };
    const velha = await open("Velha");
    const paralela = await open("Paralela");
    // As duas abertas com o mesmo número: nenhuma é desativada.
    const ativas = async () =>
      (await db.select().from(whatsappConnections))
        .filter((c) => c.active)
        .map((c) => c.id)
        .sort();
    expect(await ativas()).toEqual([velha, paralela].sort());

    // A velha cai; a nova (mesmo número) absorve só ela.
    await db.update(whatsappConnections).set({ status: "close" }).where(eq(whatsappConnections.id, velha));
    const nova = await open("Nova");
    expect(await ativas()).toEqual([paralela, nova].sort());
    expect((await absorbSamePhoneConnections(db, org.id, nova)).moved).toBe(0);
  });
});

const PHONE = "5548996743297";
const rec = (id: string, from: string, text: string, fromMe = false, at = 1_765_000_000) => ({
  key: { id, fromMe, remoteJid: `${from}@s.whatsapp.net` },
  pushName: "Cliente",
  messageType: "conversation",
  message: { conversation: text },
  messageTimestamp: at,
});

describe("excluir não apaga o histórico", () => {
  it("conversas ficam; a conexão nova do mesmo número puxa todas", async () => {
    const { adminActor, org } = await setup(1);
    const open = async (name: string) => {
      const c = await createConnection(db, evo, adminActor, org.id, { name }, BASE);
      const inst = await instanceNameOf(c.id);
      await fake.scan(inst, PHONE);
      await refreshConnection(db, evo, adminActor, org.id, c.id);
      return { id: c.id, inst };
    };
    const velha = await open("Loja");
    const { token } = webhookOf(velha.inst);
    await handleEvolutionWebhook(db, velha.id, token, {
      event: "messages.upsert",
      instance: velha.inst,
      data: rec("H1", "5548999990001", "Oi, quero o Kwid"),
    });
    expect(await db.select().from(messages)).toHaveLength(1);

    await deleteConnection(db, evo, adminActor, org.id, velha.id);
    expect(await db.select().from(conversations)).toHaveLength(1);
    expect(await db.select().from(messages)).toHaveLength(1);
    // Aviso atrasado da Evolution para a conexão excluída é recusado.
    expect((await handleEvolutionWebhook(db, velha.id, token, { event: "connection.update" })).status).toBe(
      404,
    );

    // Cabe no limite de 1: a excluída não conta.
    const nova = await open("Loja nova");
    const [conv] = await db.select().from(conversations);
    expect(conv?.connectionId).toBe(nova.id);
    const [msg] = await db.select().from(messages);
    expect(msg?.connectionId).toBe(nova.id);
  });
});

describe("importar histórico do WhatsApp", () => {
  it("grava o histórico guardado na Evolution (inclusive da instância antiga) sem lead, IA ou aviso", async () => {
    const { adminActor, org } = await setup(2);
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const inst = await instanceNameOf(c.id);
    await fake.scan(inst, PHONE);
    await refreshConnection(db, evo, adminActor, org.id, c.id);

    // Instância antiga do mesmo número que a Evolution não apagou (está na fila de limpeza).
    const old = "crm_greencarveiculos_antiga1";
    fake.instances.set(old, {
      state: "close",
      ownerJid: `${PHONE}@s.whatsapp.net`,
      profileName: null,
      webhook: null,
      qrCount: 0,
    });
    await db.insert(evolutionLeftovers).values({ instanceName: old });
    // Instância de outro número: não pode entrar.
    const other = "crm_greencarveiculos_outro01";
    fake.instances.set(other, {
      state: "open",
      ownerJid: "5511900000000@s.whatsapp.net",
      profileName: null,
      webhook: null,
      qrCount: 0,
    });
    await db.insert(evolutionLeftovers).values({ instanceName: other });

    fake.stored.set(inst, [
      rec("N1", "5548999990001", "Bom dia"),
      { key: { id: "G1", fromMe: false, remoteJid: "1203630@g.us" }, message: { conversation: "grupo" } },
    ]);
    fake.stored.set(old, [
      rec("O1", "5548999990001", "Ainda tem o Kwid?", false, 1_764_000_000),
      rec("O2", "5548999990001", "Tem sim!", true, 1_764_000_100),
      rec("N1", "5548999990001", "Bom dia"),
      { key: { id: "G2", fromMe: false, remoteJid: "123@g.us" }, message: { conversation: "grupo" } },
    ]);
    fake.stored.set(other, [rec("X1", "5548999990009", "não é desta loja")]);

    const { job, done } = await startHistoryImport(db, evo, adminActor, org.id, c.id);
    await done;
    expect(job.sources).toEqual([inst, old]);
    expect(job).toMatchObject({ running: false, imported: 3, duplicates: 1, error: null });
    const all = await db.select().from(messages);
    expect(all.map((m) => m.externalId).sort()).toEqual(["N1", "O1", "O2"]);
    expect(all.every((m) => m.connectionId === c.id)).toBe(true);
    const [conv] = await db.select().from(conversations);
    expect(conv?.unreadCount).toBe(0);
    expect(await db.select().from(deals)).toHaveLength(0);
    expect(fake.sent).toHaveLength(0);
    expect(fake.calls.some((x) => x.path.includes("GREENCAR"))).toBe(false);

    // Rodar de novo não duplica.
    const again = await startHistoryImport(db, evo, adminActor, org.id, c.id);
    await again.done;
    expect(again.job.imported).toBe(0);
    expect(await db.select().from(messages)).toHaveLength(3);
  });

  it("cliente que escreveu nas últimas 48 h e só veio na importação vira lead, sem aviso nem IA", async () => {
    const { adminActor, org } = await setup(2);
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const inst = await instanceNameOf(c.id);
    await fake.scan(inst, PHONE);
    await refreshConnection(db, evo, adminActor, org.id, c.id);
    const now = Math.floor(Date.now() / 1000);
    fake.stored.set(inst, [
      // Veio do anúncio ontem à noite, enquanto o CRM não recebia.
      {
        key: { id: "AD1", fromMe: false, remoteJid: "5548999990021@s.whatsapp.net" },
        pushName: "Lead do anúncio",
        messageType: "extendedTextMessage",
        message: {
          extendedTextMessage: {
            text: "Olá! Tenho interesse e queria mais informações.",
            contextInfo: {
              externalAdReply: {
                sourceType: "ad",
                sourceId: "120200",
                title: "Onix 2024",
                sourceUrl: "https://fb.me/x",
              },
            },
          },
        },
        messageTimestamp: now - 15 * 3600,
      },
      rec("AD2", "5548999990021", "Opa", true, now - 14 * 3600),
      // Conversa antiga: continua só histórico.
      rec("OLD1", "5548999990022", "Ainda tem?", false, now - 5 * 24 * 3600),
    ]);
    const { done } = await startHistoryImport(db, evo, adminActor, org.id, c.id);
    await done;
    const all = await db.select().from(deals);
    expect(all).toHaveLength(1);
    expect(all[0]).toMatchObject({ adId: "120200", adTitle: "Onix 2024" });
    const src = await db.query.dealSources.findFirst({
      where: (s, { eq }) => eq(s.id, all[0]?.sourceId ?? ""),
    });
    expect(src?.key).toBe("meta_ads");
    expect(fake.sent).toHaveLength(0);
    // Rodar de novo não cria outro.
    await (await startHistoryImport(db, evo, adminActor, org.id, c.id)).done;
    expect(await db.select().from(deals)).toHaveLength(1);
  });
});

describe("histórico com @lid (sem número)", () => {
  it("liga as conversas ao contato e à negociação de quem já estava no CRM", async () => {
    const { adminActor, org } = await setup(1);
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const inst = await instanceNameOf(c.id);
    await fake.scan(inst, PHONE);
    await refreshConnection(db, evo, adminActor, org.id, c.id);
    const token = new URL(fake.instances.get(inst)?.webhook ?? "").searchParams.get("t") ?? "";

    // Três clientes que já estavam no CRM (contato com número e negociação).
    for (const [i, phone] of ["5548999990001", "5548999990002", "5548999990003"].entries())
      await handleEvolutionWebhook(db, c.id, token, {
        event: "messages.upsert",
        instance: inst,
        data: {
          key: { id: `L${i}`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
          pushName: ["Tiago", "Dai", "Rosa"][i],
          message: { conversation: "oi" },
        },
      });
    expect(await db.select().from(deals)).toHaveLength(3);
    // A conversa antiga se perdeu (ex.: conexão excluída antes da correção): só ficam contato e negociação.
    await db.delete(conversations);

    const lidRec = (id: string, lid: string, text: string, extra: Record<string, unknown> = {}) => ({
      key: { id, fromMe: false, remoteJid: `${lid}@lid`, ...extra },
      pushName: lid,
      message: { conversation: text },
      messageTimestamp: 1_765_000_000,
    });
    fake.stored.set(inst, [
      // 1) Evolution sabe o lid desse número (checagem de números).
      lidRec("H1", "111111111111111", "Quero o Corolla"),
      // 2) Uma das mensagens já traz o número junto do lid.
      lidRec("H2", "222222222222222", "Manda os dados", {
        remoteJidAlt: "5548999990002@s.whatsapp.net",
      }),
      lidRec("H3", "222222222222222", "Segue"),
      // 3) Ninguém sabe o número, mas a Evolution sabe o nome.
      lidRec("H4", "333333333333333", "Qual o valor?"),
    ]);
    fake.lids.set("5548999990001", "111111111111111@lid");
    fake.contacts.set(inst, [{ remoteJid: "333333333333333@lid", pushName: "Desconhecido da Silva" }]);

    const { job, done } = await startHistoryImport(db, evo, adminActor, org.id, c.id);
    await done;
    expect(job).toMatchObject({ error: null, imported: 4, linked: 1, named: 1 });

    const all = await db.select().from(contacts);
    // Lid 1 e 2 juntaram nos contatos do número; o 3 continua lid, mas com nome.
    expect(all.filter((x) => x.waJid.endsWith("@lid")).map((x) => x.pushName)).toEqual([
      "Desconhecido da Silva",
    ]);
    const tiago = all.find((x) => x.phone === "5548999990001");
    const dai = all.find((x) => x.phone === "5548999990002");
    expect(tiago?.pushName).toBe("Tiago");
    const convs = await db.select().from(conversations);
    const byContact = (id?: string) => convs.find((x) => x.contactId === id);
    const tiagoMsgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, byContact(tiago?.id)?.id ?? ""));
    expect(tiagoMsgs.map((m) => m.externalId)).toEqual(["H1"]);
    const daiMsgs = await db
      .select()
      .from(messages)
      .where(eq(messages.conversationId, byContact(dai?.id)?.id ?? ""));
    expect(daiMsgs.map((m) => m.externalId).sort()).toEqual(["H2", "H3"]);
    // Negociações continuam nos contatos do número (e agora têm conversa).
    const ds = await db.select().from(deals);
    expect(
      ds.every(
        (d) =>
          convs.some((x) => x.contactId === d.contactId) ||
          d.contactId === all.find((x) => x.phone === "5548999990003")?.id,
      ),
    ).toBe(true);
    expect(convs).toHaveLength(3);
  });

  it("sem o número pela Evolution, reconhece o cliente pelo horário da 1ª mensagem ou pelo nome", async () => {
    const { adminActor, org } = await setup(1);
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const inst = await instanceNameOf(c.id);
    await fake.scan(inst, PHONE);
    await refreshConnection(db, evo, adminActor, org.id, c.id);
    const token = new URL(fake.instances.get(inst)?.webhook ?? "").searchParams.get("t") ?? "";
    for (const [i, [phone, name]] of [
      ["5548999990011", "Elis"],
      ["5548999990012", "salmos 125"],
      ["5548999990013", "Ana"],
    ].entries())
      await handleEvolutionWebhook(db, c.id, token, {
        event: "messages.upsert",
        instance: inst,
        data: {
          key: { id: `T${i}`, remoteJid: `${phone}@s.whatsapp.net`, fromMe: false },
          pushName: name,
          message: { conversation: "oi" },
        },
      });
    // Elis nasceu agora; os outros dois, há uma semana (o horário não bate).
    await db.execute(
      sql`update contacts set created_at = now() - interval '7 days' where phone <> '5548999990011'`,
    );
    await db.delete(conversations);
    const now = Math.floor(Date.now() / 1000);
    fake.stored.set(inst, [
      // Elis: horário da primeira mensagem bate com a criação do contato (nome desconhecido).
      {
        key: { id: "E1", fromMe: false, remoteJid: "555555555555555@lid" },
        pushName: "555555555555555",
        message: { conversation: "oi" },
        messageTimestamp: now,
      },
      // salmos 125: horário não bate, mas o nome é único dos dois lados.
      {
        key: { id: "S1", fromMe: false, remoteJid: "666666666666666@lid" },
        pushName: "salmos 125",
        message: { conversation: "oi" },
        messageTimestamp: now - 3 * 86400,
      },
      // Dois "Ana" lid: ambíguo, não liga.
      {
        key: { id: "A1", fromMe: false, remoteJid: "777777777777777@lid" },
        pushName: "Ana",
        message: { conversation: "oi" },
        messageTimestamp: now - 3 * 86400,
      },
      {
        key: { id: "A2", fromMe: false, remoteJid: "888888888888888@lid" },
        pushName: "Ana",
        message: { conversation: "oi" },
        messageTimestamp: now - 3 * 86400,
      },
    ]);
    const { job, done } = await startHistoryImport(db, evo, adminActor, org.id, c.id);
    await done;
    expect(job).toMatchObject({ error: null, linked: 2 });
    const cs = await db.select().from(contacts);
    expect(
      cs
        .filter((x) => x.waJid.endsWith("@lid"))
        .map((x) => x.pushName)
        .sort(),
    ).toEqual(["Ana", "Ana"]);
    const convs = await db.select().from(conversations);
    const elis = cs.find((x) => x.phone === "5548999990011");
    const salmos = cs.find((x) => x.phone === "5548999990012");
    expect(convs.some((x) => x.contactId === elis?.id)).toBe(true);
    expect(convs.some((x) => x.contactId === salmos?.id)).toBe(true);
  });

  it("mensagem nova com lid e número junta a conversa do histórico no contato do número", async () => {
    const { adminActor, org } = await setup(1);
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const inst = await instanceNameOf(c.id);
    await fake.scan(inst, PHONE);
    await refreshConnection(db, evo, adminActor, org.id, c.id);
    const token = new URL(fake.instances.get(inst)?.webhook ?? "").searchParams.get("t") ?? "";
    fake.stored.set(inst, [
      {
        key: { id: "H9", fromMe: false, remoteJid: "444444444444444@lid" },
        pushName: "444444444444444",
        message: { conversation: "antiga" },
        messageTimestamp: 1_765_000_000,
      },
    ]);
    await (await startHistoryImport(db, evo, adminActor, org.id, c.id)).done;
    expect((await db.select().from(contacts)).map((x) => x.waJid)).toEqual(["444444444444444@lid"]);

    await handleEvolutionWebhook(db, c.id, token, {
      event: "messages.upsert",
      instance: inst,
      data: {
        key: {
          id: "N9",
          fromMe: false,
          remoteJid: "444444444444444@lid",
          remoteJidAlt: "5548999990004@s.whatsapp.net",
        },
        pushName: "Joana",
        message: { conversation: "voltei" },
      },
    });
    const cs = await db.select().from(contacts);
    expect(cs.map((x) => [x.waJid, x.pushName])).toEqual([["5548999990004@s.whatsapp.net", "Joana"]]);
    const ms = await db.select().from(messages);
    expect(new Set(ms.map((m) => m.conversationId)).size).toBe(1);
  });
});

describe("excluir com a Evolution travada", () => {
  it("tira do CRM na hora e apaga a instância depois, quando a Evolution deixar", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const name = await instanceNameOf(c.id);
    fake.instances.get(name)!.state = "connecting";
    fake.deleteFails = true;
    try {
      const r = await deleteConnection(db, evo, adminActor, org.id, c.id);
      expect(r.pendingInEvolution).toBe(true);
      expect((await listConnections(db, adminActor, org.id)).connections).toHaveLength(0);
      expect(fake.instances.has(name)).toBe(true);
      // Na primeira semana a instância fica (ainda dá para importar o histórico dela).
      expect(await cleanupEvolutionLeftovers(db, evo)).toEqual({ removed: 0, pending: 0 });
      await db.update(evolutionLeftovers).set({ createdAt: new Date(Date.now() - 8 * 86_400_000) });

      // Continua travada: fica na fila e conta a tentativa.
      expect(await cleanupEvolutionLeftovers(db, evo)).toEqual({ removed: 0, pending: 1 });
      const [row] = await db.select().from(evolutionLeftovers);
      expect(row?.attempts).toBe(1);
    } finally {
      fake.deleteFails = false;
    }
    expect(await cleanupEvolutionLeftovers(db, evo)).toEqual({ removed: 1, pending: 0 });
    expect(fake.instances.has(name)).toBe(false);
    expect(await db.select().from(evolutionLeftovers)).toHaveLength(0);
    expect(fake.instances.get("GREENCAR")?.state).toBe("open");
  });

  it("instância que já sumiu da Evolution sai da fila sem erro", async () => {
    await db
      .insert(evolutionLeftovers)
      .values({ instanceName: "crm_sumiu_abc123", createdAt: new Date(Date.now() - 8 * 86_400_000) });
    expect(await cleanupEvolutionLeftovers(db, evo)).toEqual({ removed: 1, pending: 0 });
  });
});

describe("webhook da Evolution", () => {
  it("aceita só com o segredo certo e a instância certa", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const name = await instanceNameOf(c.id);
    const { token } = webhookOf(name);

    expect((await handleEvolutionWebhook(db, c.id, "errado", { event: "connection.update" })).status).toBe(
      401,
    );
    expect(
      (await handleEvolutionWebhook(db, c.id, token, { event: "connection.update", instance: "GREENCAR" }))
        .status,
    ).toBe(401);
    expect((await handleEvolutionWebhook(db, crypto.randomUUID(), token, {})).status).toBe(404);
    expect(await db.select().from(webhookEvents)).toHaveLength(0);
  });

  it("aplica QR e conexão; guarda e processa mensagens", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const name = await instanceNameOf(c.id);
    const { token } = webhookOf(name);

    await handleEvolutionWebhook(db, c.id, token, {
      event: "qrcode.updated",
      instance: name,
      data: { qrcode: { base64: "data:image/png;base64,NOVO", pairingCode: null } },
    });
    let row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, c.id) });
    expect(row?.qrCode).toBe("data:image/png;base64,NOVO");

    await handleEvolutionWebhook(db, c.id, token, {
      event: "connection.update",
      instance: name,
      data: { state: "open", wuid: "5548996743297@s.whatsapp.net", profileName: "Teste" },
    });
    row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, c.id) });
    expect(row?.status).toBe("open");
    expect(row?.phone).toBe("5548996743297");
    expect(row?.qrCode).toBeNull();

    await handleEvolutionWebhook(db, c.id, token, {
      event: "MESSAGES_UPSERT",
      instance: name,
      data: {
        key: { id: "ABC", remoteJid: "5511999999999@s.whatsapp.net", fromMe: false },
        message: { conversation: "oi" },
      },
    });
    const evs = await db.select().from(webhookEvents).orderBy(webhookEvents.createdAt);
    expect(evs.map((e) => e.event)).toEqual(["qrcode.updated", "connection.update", "messages.upsert"]);
    expect(evs[0]?.processedAt).toBeInstanceOf(Date);
    expect(JSON.stringify(evs[0]?.payload)).not.toContain("NOVO");
    expect(evs[2]?.processedAt).toBeInstanceOf(Date); // mensagens agora são processadas na hora
  });

  it("o fluxo real: a Evolution chama o webhook quando o celular lê o QR", async () => {
    const { adminActor, org } = await setup();
    const c = await createConnection(db, evo, adminActor, org.id, { name: "Loja" }, BASE);
    const name = await instanceNameOf(c.id);
    const { token } = webhookOf(name);
    // Simula o que a Evolution faz (no teste o "servidor" do CRM é a própria função).
    await handleEvolutionWebhook(db, c.id, token, {
      event: "connection.update",
      instance: name,
      data: { state: "connecting" },
    });
    let row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, c.id) });
    expect(row?.status).toBe("connecting");
    await handleEvolutionWebhook(db, c.id, token, {
      event: "connection.update",
      instance: name,
      data: { state: "close" },
    });
    row = await db.query.whatsappConnections.findFirst({ where: eq(whatsappConnections.id, c.id) });
    expect(row?.status).toBe("close");
  });
});
