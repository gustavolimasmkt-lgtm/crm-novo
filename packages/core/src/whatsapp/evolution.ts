/**
 * Cliente mínimo da Evolution API v2 (WhatsApp via QR code).
 *
 * Isolamento: a mesma Evolution pode atender outros sistemas (ex.: o WhatsApp da loja).
 * Todo método recusa nomes de instância sem o prefixo do CRM, então este cliente
 * não consegue ler, desconectar nem apagar instâncias que não foram criadas por ele.
 * Não existe aqui nenhum método que liste todas as instâncias do servidor.
 */

export const INSTANCE_PREFIX = "crm_";

/** Eventos que o CRM assina no webhook de cada instância. */
export const WEBHOOK_EVENTS = [
  "QRCODE_UPDATED",
  "CONNECTION_UPDATE",
  "MESSAGES_UPSERT",
  "MESSAGES_UPDATE",
  "SEND_MESSAGE",
] as const;

export type EvolutionState = "open" | "connecting" | "close";

export type QrCode = { base64: string | null; pairingCode: string | null };

export type InstanceInfo = {
  state: EvolutionState;
  ownerJid: string | null;
  profileName: string | null;
};

/** Mensagem citada numa resposta. */
export type Quoted = { externalId: string; text: string };

export interface EvolutionApi {
  createInstance(instanceName: string): Promise<{ qr: QrCode | null }>;
  setWebhook(instanceName: string, url: string): Promise<void>;
  connect(instanceName: string): Promise<{ state: EvolutionState | null; qr: QrCode | null }>;
  connectionState(instanceName: string): Promise<EvolutionState>;
  fetchInstance(instanceName: string): Promise<InstanceInfo | null>;
  logout(instanceName: string): Promise<void>;
  deleteInstance(instanceName: string): Promise<void>;
  /** Confere se os números têm WhatsApp e devolve o jid correto (resolve o nono dígito). */
  checkNumbers(
    instanceName: string,
    numbers: string[],
  ): Promise<{ number: string; exists: boolean; jid: string | null; lid: string | null }[]>;
  /**
   * Contatos que a Evolution conhece desta instância: jid (número ou @lid), nome do WhatsApp e,
   * quando a Evolution sabe, o jid do número por trás de um @lid.
   */
  findContacts(
    instanceName: string,
  ): Promise<{ jid: string; pushName: string | null; phoneJid: string | null }[]>;
  /** delay (ms): a Evolution mostra "digitando..." por esse tempo antes de enviar. */
  sendText(
    instanceName: string,
    to: string,
    text: string,
    opts?: { delay?: number; quoted?: Quoted },
  ): Promise<SentMessage>;
  sendMedia(
    instanceName: string,
    to: string,
    media: {
      kind: "image" | "video" | "document";
      mime: string;
      base64: string;
      fileName: string;
      caption?: string;
      quoted?: Quoted;
    },
  ): Promise<SentMessage>;
  /** Edita uma mensagem de texto enviada por nós. */
  editText(instanceName: string, remoteJid: string, externalId: string, text: string): Promise<void>;
  /** Apaga para todos uma mensagem enviada por nós. */
  deleteForEveryone(instanceName: string, remoteJid: string, externalId: string): Promise<void>;
  /** Arquiva (ou desarquiva) a conversa no próprio WhatsApp. Pede a última mensagem da conversa. */
  archiveChat(
    instanceName: string,
    remoteJid: string,
    last: { externalId: string; fromMe: boolean },
    archive: boolean,
  ): Promise<void>;
  sendAudio(instanceName: string, to: string, base64: string): Promise<SentMessage>;
  /**
   * Mensagens que a Evolution guardou desta instância (inclui o histórico que o celular manda ao
   * conectar, quando a Evolution está configurada para guardar). Paginado, das mais novas às antigas.
   */
  findMessages(
    instanceName: string,
    page: number,
    perPage: number,
  ): Promise<{ records: unknown[]; total: number; pages: number }>;
  /** Baixa a mídia de uma mensagem (a partir da mensagem original guardada). */
  getMedia(
    instanceName: string,
    raw: unknown,
  ): Promise<{ base64: string; mime: string | null; fileName: string | null }>;
}

export type SentMessage = { externalId: string; raw: unknown };

export class EvolutionError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "EvolutionError";
  }
}

export function assertOwnedInstance(instanceName: string) {
  if (!instanceName.startsWith(INSTANCE_PREFIX) || !/^[a-z0-9_-]{5,80}$/.test(instanceName)) {
    throw new EvolutionError(`Instância fora do CRM recusada: ${instanceName}`);
  }
}

function toState(v: unknown): EvolutionState {
  return v === "open" || v === "connecting" ? v : "close";
}

function toQr(v: unknown): QrCode | null {
  if (!v || typeof v !== "object") return null;
  const o = v as Record<string, unknown>;
  const base64 = typeof o.base64 === "string" && o.base64 ? o.base64 : null;
  const pairingCode = typeof o.pairingCode === "string" && o.pairingCode ? o.pairingCode : null;
  return base64 || pairingCode ? { base64, pairingCode } : null;
}

export function createEvolutionClient(opts: {
  baseUrl: string;
  apiKey: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): EvolutionApi {
  const base = opts.baseUrl.replace(/\/+$/, "");
  const doFetch = opts.fetchImpl ?? fetch;

  async function call(method: string, path: string, body?: unknown, allow404 = false): Promise<unknown> {
    let res: Response;
    try {
      res = await doFetch(`${base}${path}`, {
        method,
        headers: { apikey: opts.apiKey, ...(body ? { "content-type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(opts.timeoutMs ?? 15_000),
      });
    } catch (e) {
      throw new EvolutionError(`Evolution indisponível (${(e as Error).message})`);
    }
    const text = await res.text();
    let json: unknown = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (res.status === 404 && allow404) return null;
    if (!res.ok) {
      const detail =
        json && typeof json === "object"
          ? JSON.stringify((json as Record<string, unknown>).response ?? json).slice(0, 300)
          : String(text).slice(0, 300);
      throw new EvolutionError(`Evolution respondeu ${res.status}: ${detail}`, res.status);
    }
    return json;
  }

  const enc = encodeURIComponent;

  return {
    async createInstance(instanceName) {
      assertOwnedInstance(instanceName);
      const r = (await call("POST", "/instance/create", {
        instanceName,
        qrcode: true,
        integration: "WHATSAPP-BAILEYS",
      })) as Record<string, unknown> | null;
      return { qr: toQr(r?.qrcode) };
    },

    async setWebhook(instanceName, url) {
      assertOwnedInstance(instanceName);
      try {
        // Formato da v2.2+
        await call("POST", `/webhook/set/${enc(instanceName)}`, {
          webhook: { enabled: true, url, byEvents: false, base64: false, events: [...WEBHOOK_EVENTS] },
        });
      } catch (e) {
        if (!(e instanceof EvolutionError) || e.status !== 400) throw e;
        // Formato das versões 2.0/2.1
        await call("POST", `/webhook/set/${enc(instanceName)}`, {
          enabled: true,
          url,
          webhookByEvents: false,
          webhookBase64: false,
          events: [...WEBHOOK_EVENTS],
        });
      }
    },

    async connect(instanceName) {
      assertOwnedInstance(instanceName);
      const r = (await call("GET", `/instance/connect/${enc(instanceName)}`)) as Record<
        string,
        unknown
      > | null;
      const inst = r?.instance as Record<string, unknown> | undefined;
      return { state: inst?.state ? toState(inst.state) : null, qr: toQr(r) };
    },

    async connectionState(instanceName) {
      assertOwnedInstance(instanceName);
      const r = (await call(
        "GET",
        `/instance/connectionState/${enc(instanceName)}`,
        undefined,
        true,
      )) as Record<string, unknown> | null;
      const inst = r?.instance as Record<string, unknown> | undefined;
      return toState(inst?.state);
    },

    async fetchInstance(instanceName) {
      assertOwnedInstance(instanceName);
      const r = await call(
        "GET",
        `/instance/fetchInstances?instanceName=${enc(instanceName)}`,
        undefined,
        true,
      );
      const list = Array.isArray(r) ? r : r ? [r] : [];
      // Confere o nome: nunca aproveita dados de outra instância.
      const found = list.find((i) => {
        const o = i as Record<string, unknown>;
        const name = o.name ?? (o.instance as Record<string, unknown> | undefined)?.instanceName;
        return name === instanceName;
      }) as Record<string, unknown> | undefined;
      if (!found) return null;
      const inner = (found.instance as Record<string, unknown> | undefined) ?? found;
      return {
        state: toState(inner.connectionStatus ?? inner.status ?? inner.state),
        ownerJid:
          typeof inner.ownerJid === "string"
            ? inner.ownerJid
            : typeof inner.owner === "string"
              ? inner.owner
              : null,
        profileName: typeof inner.profileName === "string" ? inner.profileName : null,
      };
    },

    async logout(instanceName) {
      assertOwnedInstance(instanceName);
      await call("DELETE", `/instance/logout/${enc(instanceName)}`, undefined, true);
    },

    async deleteInstance(instanceName) {
      assertOwnedInstance(instanceName);
      await call("DELETE", `/instance/delete/${enc(instanceName)}`, undefined, true);
    },

    async checkNumbers(instanceName, numbers) {
      assertOwnedInstance(instanceName);
      const r = await call("POST", `/chat/whatsappNumbers/${enc(instanceName)}`, { numbers });
      const list = Array.isArray(r) ? r : [];
      return list.map((i) => {
        const o = i as Record<string, unknown>;
        const jid = typeof o.jid === "string" ? o.jid : null;
        return {
          number: String(o.number ?? ""),
          exists: o.exists === true,
          jid,
          lid: toLid(o.lid) ?? (jid?.endsWith("@lid") ? jid : null),
        };
      });
    },

    async findContacts(instanceName) {
      assertOwnedInstance(instanceName);
      const r = await call("POST", `/chat/findContacts/${enc(instanceName)}`, { where: {} }, true);
      const list = Array.isArray(r) ? r : [];
      const out: { jid: string; pushName: string | null; phoneJid: string | null }[] = [];
      for (const i of list) {
        const o = (i ?? {}) as Record<string, unknown>;
        const jid = typeof o.remoteJid === "string" ? o.remoteJid : typeof o.id === "string" ? o.id : null;
        if (!jid) continue;
        const name = [o.pushName, o.name, o.verifiedName].find((v) => typeof v === "string" && v.trim());
        const phoneJid =
          [o.remoteJidAlt, o.phoneNumber, o.pn, o.jid].map((v) => toPhoneJid(v)).find((v) => v !== null) ??
          null;
        out.push({ jid, pushName: typeof name === "string" ? name.trim() : null, phoneJid });
      }
      return out;
    },

    async sendText(instanceName, to, text, opts) {
      assertOwnedInstance(instanceName);
      const delay = opts?.delay ? Math.min(15_000, Math.max(0, Math.round(opts.delay))) : undefined;
      return sent(
        await call("POST", `/message/sendText/${enc(instanceName)}`, {
          number: to,
          text,
          ...(delay ? { delay } : {}),
          ...(opts?.quoted
            ? { quoted: { key: { id: opts.quoted.externalId }, message: { conversation: opts.quoted.text } } }
            : {}),
        }),
      );
    },

    async sendMedia(instanceName, to, m) {
      assertOwnedInstance(instanceName);
      return sent(
        await call("POST", `/message/sendMedia/${enc(instanceName)}`, {
          number: to,
          mediatype: m.kind,
          mimetype: m.mime,
          media: m.base64,
          fileName: m.fileName,
          ...(m.caption ? { caption: m.caption } : {}),
          ...(m.quoted
            ? { quoted: { key: { id: m.quoted.externalId }, message: { conversation: m.quoted.text } } }
            : {}),
        }),
      );
    },

    async editText(instanceName, remoteJid, externalId, text) {
      assertOwnedInstance(instanceName);
      await call("POST", `/chat/updateMessage/${enc(instanceName)}`, {
        number: remoteJid.split("@")[0],
        key: { remoteJid, fromMe: true, id: externalId },
        text,
      });
    },

    async deleteForEveryone(instanceName, remoteJid, externalId) {
      assertOwnedInstance(instanceName);
      await call("DELETE", `/chat/deleteMessageForEveryone/${enc(instanceName)}`, {
        id: externalId,
        remoteJid,
        fromMe: true,
      });
    },

    async archiveChat(instanceName, remoteJid, last, archive) {
      assertOwnedInstance(instanceName);
      await call("POST", `/chat/archiveChat/${enc(instanceName)}`, {
        lastMessage: { key: { remoteJid, fromMe: last.fromMe, id: last.externalId } },
        chat: remoteJid,
        archive,
      });
    },

    async sendAudio(instanceName, to, base64) {
      assertOwnedInstance(instanceName);
      return sent(
        await call("POST", `/message/sendWhatsAppAudio/${enc(instanceName)}`, { number: to, audio: base64 }),
      );
    },

    async findMessages(instanceName, page, perPage) {
      assertOwnedInstance(instanceName);
      const r = (await call("POST", `/chat/findMessages/${enc(instanceName)}`, {
        where: {},
        page,
        offset: perPage,
      })) as Record<string, unknown> | null;
      // v2.2+: { messages: { total, pages, currentPage, records } }; versões antigas devolvem a lista.
      const box = (r?.messages ?? r) as Record<string, unknown> | unknown[] | null;
      if (Array.isArray(box)) return { records: box, total: box.length, pages: 1 };
      const records = Array.isArray(box?.records) ? (box.records as unknown[]) : [];
      return {
        records,
        total: typeof box?.total === "number" ? box.total : records.length,
        pages: typeof box?.pages === "number" ? box.pages : 1,
      };
    },

    async getMedia(instanceName, raw) {
      assertOwnedInstance(instanceName);
      const r = (await call("POST", `/chat/getBase64FromMediaMessage/${enc(instanceName)}`, {
        message: raw,
        convertToMp4: false,
      })) as Record<string, unknown> | null;
      const base64 = typeof r?.base64 === "string" ? r.base64 : "";
      if (!base64) throw new EvolutionError("Evolution não devolveu a mídia");
      return {
        base64: base64.replace(/^data:[^;]+;base64,/, ""),
        mime: typeof r?.mimetype === "string" ? r.mimetype : null,
        fileName: typeof r?.fileName === "string" ? r.fileName : null,
      };
    },
  };

  function sent(r: unknown): SentMessage {
    const key = (r as Record<string, unknown> | null)?.key as Record<string, unknown> | undefined;
    const id = typeof key?.id === "string" ? key.id : null;
    if (!id) throw new EvolutionError("Evolution não confirmou o envio (sem id da mensagem)");
    return { externalId: id, raw: r };
  }
}

/** "554896229897@s.whatsapp.net" -> "554896229897" */
export function jidToPhone(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const digits = jid.split("@")[0]?.split(":")[0]?.replace(/\D/g, "") ?? "";
  return digits || null;
}

/** "554896229897" -> "(48) 9622-9897"; outros países ficam com +código. */
export function formatPhone(phone: string | null | undefined): string {
  if (!phone) return "";
  const d = phone.replace(/\D/g, "");
  if (d.startsWith("55") && (d.length === 12 || d.length === 13)) {
    const ddd = d.slice(2, 4);
    const rest = d.slice(4);
    return `(${ddd}) ${rest.slice(0, rest.length - 4)}-${rest.slice(-4)}`;
  }
  return `+${d}`;
}

/** "123@lid" ou "123" (quando o campo é de lid) viram "123@lid". */
function toLid(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  if (v.endsWith("@lid")) return v;
  return /^\d{6,}$/.test(v) ? `${v}@lid` : null;
}

/** Jid do número ("5548...@s.whatsapp.net") a partir de um jid ou de só dígitos. */
function toPhoneJid(v: unknown): string | null {
  if (typeof v !== "string" || !v) return null;
  if (v.endsWith("@s.whatsapp.net")) return v;
  const d = v.replace(/\D/g, "");
  return !v.includes("@") && d.length >= 10 && d.length <= 15 ? `${d}@s.whatsapp.net` : null;
}

/** Monta o destino para a Evolution: número puro para @s.whatsapp.net, jid completo para outros (@lid). */
export function jidToTarget(jid: string): string {
  return jid.endsWith("@s.whatsapp.net") ? (jid.split("@")[0] ?? jid) : jid;
}

/**
 * Normaliza número digitado. Brasileiro: põe 55 e, se for celular com 8 dígitos, o 9 na frente.
 * Devolve só dígitos ou null se inválido.
 */
export function normalizePhoneInput(
  input: string,
  opts: { brazil?: boolean; landline?: boolean } = {},
): string | null {
  let d = input.replace(/\D/g, "").replace(/^0+/, "");
  if (opts.brazil !== false) {
    if (!(d.startsWith("55") && d.length >= 12)) d = `55${d}`;
    const local = d.slice(4);
    if (!opts.landline && local.length === 8 && /^[6-9]/.test(local)) d = `${d.slice(0, 4)}9${local}`;
    if (d.length < 12 || d.length > 13) return null;
    return d;
  }
  return d.length >= 8 && d.length <= 15 ? d : null;
}

/**
 * Variações do mesmo celular brasileiro com e sem o 9 (o WhatsApp guarda muitos números antigos sem ele).
 * Ex.: 5548999253654 <-> 554899253654.
 */
export function phoneVariants(phone: string): string[] {
  const d = phone.replace(/\D/g, "");
  if (d.startsWith("55") && d.length === 13 && d[4] === "9") return [d, d.slice(0, 4) + d.slice(5)];
  if (d.startsWith("55") && d.length === 12 && /[6-9]/.test(d[4] ?? ""))
    return [d, `${d.slice(0, 4)}9${d.slice(4)}`];
  return [d];
}
