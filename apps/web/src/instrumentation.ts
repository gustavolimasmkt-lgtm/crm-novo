/**
 * Ao subir o servidor:
 * - reprocessa eventos da Evolution que falharam (a cada 30 s);
 * - Meta: API de Conversões e nomes dos anúncios (a cada 60 s);
 * - CRM: move negociações paradas pelas regras de inatividade (a cada 5 min);
 * - confere se cada WhatsApp continua conectado e avisa a equipe se cair (a cada 2 min);
 * - envia os avisos de WhatsApp para a equipe (a cada 5 s);
 * - lembra os clientes das visitas, avisa tarefas, envia mensagens agendadas, campanhas e fluxos (a cada 20 s);
 * - follow-up: a IA retoma clientes que pararam de responder (a cada 20 s, respeitando o anti-bloqueio);
 * - envia as respostas agendadas do agente de IA (a cada 3 s);
 * - resumo da manhã (follow ups e clientes esperando) no WhatsApp de cada pessoa, seg a sáb às 8h (confere a cada 10 min);
 * - apaga na Evolution as instâncias de conexões excluídas que ela recusou na hora (a cada 5 min);
 * - baixa em segundo plano fotos, áudios e figurinhas recebidos (a cada 15 s);
 * - transcreve os áudios sem texto, novos e antigos, se houver TRANSCRIBE_API_KEY (3 a cada 10 s,
 *   dentro do limite de 20 por minuto do plano grátis da Groq).
 */
export async function register() {
  if (process.env.NEXT_RUNTIME !== "nodejs" || !process.env.DATABASE_URL) return;
  const core = await import("@crm/core");
  const { getDb } = await import("@crm/db");
  const g = globalThis as unknown as { __crmTimers?: boolean };
  if (g.__crmTimers) return;
  g.__crmTimers = true;

  setInterval(() => {
    core.processPendingEvents(getDb()).catch((e) => console.error("[reprocessador]", e));
  }, 30_000).unref?.();

  // Meta: envia eventos da API de Conversões e busca nomes de anúncios (a cada 60 s).
  let metaRunning = false;
  setInterval(async () => {
    if (metaRunning) return;
    metaRunning = true;
    try {
      await core.processCapi(getDb());
      await core.syncAdNames(getDb());
    } catch (e) {
      console.error("[meta]", e);
    } finally {
      metaRunning = false;
    }
  }, 60_000).unref?.();

  // Resumo da manhã no WhatsApp da equipe (uma vez por dia; a fila de avisos faz o envio).
  let digestRunning = false;
  setInterval(async () => {
    if (digestRunning || !process.env.APP_URL) return;
    digestRunning = true;
    try {
      const n = await core.sendMorningDigests(getDb(), process.env.APP_URL);
      if (n) console.log(`[resumo da manhã] ${n} resumo(s) na fila`);
    } catch (e) {
      console.error("[resumo da manhã]", e);
    } finally {
      digestRunning = false;
    }
  }, 600_000).unref?.();

  // CRM: move negociações paradas conforme as regras de inatividade (a cada 5 min).
  let idleRunning = false;
  setInterval(async () => {
    if (idleRunning) return;
    idleRunning = true;
    try {
      const n = await core.processInactivity(getDb());
      if (n) console.log(`[inatividade] ${n} negociação(ões) movida(s)`);
    } catch (e) {
      console.error("[inatividade]", e);
    } finally {
      idleRunning = false;
    }
  }, 300_000).unref?.();

  const { EVOLUTION_API_URL: evoUrl, EVOLUTION_API_KEY: evoKey } = process.env;
  if (evoUrl && evoKey) {
    const evo = core.createEvolutionClient({ baseUrl: evoUrl, apiKey: evoKey });
    // Conexões excluídas cuja instância a Evolution recusou apagar (WhatsApp travado): tenta de novo.
    let cleaning = false;
    setInterval(async () => {
      if (cleaning) return;
      cleaning = true;
      try {
        const r = await core.cleanupEvolutionLeftovers(getDb(), evo);
        if (r.removed) console.log(`[evolution] ${r.removed} instância(s) pendente(s) apagada(s)`);
      } catch (e) {
        console.error("[evolution] limpeza", e);
      } finally {
        cleaning = false;
      }
    }, 300_000).unref?.();
    // Fotos, áudios e figurinhas recebidos: baixa em segundo plano para a conversa abrir na hora.
    let prefetching = false;
    setInterval(async () => {
      if (prefetching) return;
      prefetching = true;
      try {
        await core.prefetchRecentMedia(getDb(), evo);
      } catch (e) {
        console.error("[mídia]", e);
      } finally {
        prefetching = false;
      }
    }, 15_000).unref?.();
    // Áudios sem texto (novos e histórico): transcreve em segundo plano, dos mais novos aos antigos.
    if (process.env.TRANSCRIBE_API_KEY) {
      const stt = core.createTranscriber({
        apiKey: process.env.TRANSCRIBE_API_KEY,
        baseUrl: process.env.TRANSCRIBE_BASE_URL || undefined,
        model: process.env.TRANSCRIBE_MODEL || undefined,
      });
      let transcribing = false;
      setInterval(async () => {
        if (transcribing) return;
        transcribing = true;
        try {
          const n = await core.transcribePendingAudio(getDb(), evo, stt);
          if (n) console.log(`[transcrição] ${n} áudio(s) transcrito(s)`);
        } catch (e) {
          console.error("[transcrição]", e);
        } finally {
          transcribing = false;
        }
      }, 10_000).unref?.();
    } else {
      console.warn("[transcrição] desligada: falta TRANSCRIBE_API_KEY");
    }
    let sending = false;
    setInterval(async () => {
      if (sending) return;
      sending = true;
      try {
        await core.processOutbox(getDb(), evo);
      } catch (e) {
        console.error("[avisos]", e);
      } finally {
        sending = false;
      }
    }, 5_000).unref?.();
    let reminding = false;
    setInterval(async () => {
      if (reminding) return;
      reminding = true;
      try {
        await core.processReminders(getDb(), evo);
        await core.processTaskAlerts(getDb());
        await core.processScheduled(getDb(), evo);
        await core.processCampaigns(getDb(), evo);
        await core.processFlows(getDb(), evo);
      } catch (e) {
        console.error("[lembretes]", e);
      } finally {
        reminding = false;
      }
    }, 20_000).unref?.();
    // Monitor: confere na Evolution se cada WhatsApp continua conectado (a cada 2 min).
    let monitoring = false;
    setInterval(async () => {
      if (monitoring) return;
      monitoring = true;
      try {
        const r = await core.monitorConnections(getDb(), evo);
        if (r.alerted) console.warn(`[monitor] ${r.alerted} conexão(ões) fora do ar`);
      } catch (e) {
        console.error("[monitor]", e);
      } finally {
        monitoring = false;
      }
    }, 120_000).unref?.();
  }

  const {
    EVOLUTION_API_URL,
    EVOLUTION_API_KEY,
    ANTHROPIC_API_KEY,
    ANTHROPIC_BASE_URL,
    ANTHROPIC_WORKSPACE_ID,
  } = process.env;
  if (!EVOLUTION_API_URL || !EVOLUTION_API_KEY || !ANTHROPIC_API_KEY) {
    console.warn("[agente] desligado: falta EVOLUTION_API_URL, EVOLUTION_API_KEY ou ANTHROPIC_API_KEY");
    return;
  }
  const deps = {
    evo: core.createEvolutionClient({ baseUrl: EVOLUTION_API_URL, apiKey: EVOLUTION_API_KEY }),
    ai: core.createAnthropicClient({
      apiKey: ANTHROPIC_API_KEY,
      baseUrl: ANTHROPIC_BASE_URL || undefined,
      workspaceId: ANTHROPIC_WORKSPACE_ID || undefined,
    }),
    stt: process.env.TRANSCRIBE_API_KEY
      ? core.createTranscriber({
          apiKey: process.env.TRANSCRIBE_API_KEY,
          baseUrl: process.env.TRANSCRIBE_BASE_URL || undefined,
          model: process.env.TRANSCRIBE_MODEL || undefined,
        })
      : undefined,
  };
  let running = false;
  setInterval(async () => {
    if (running) return;
    running = true;
    try {
      await core.processAiJobs(getDb(), deps);
    } catch (e) {
      console.error("[agente]", e);
    } finally {
      running = false;
    }
  }, 3_000).unref?.();
  let following = false;
  setInterval(async () => {
    if (following) return;
    following = true;
    try {
      await core.processFollowups(getDb(), deps);
    } catch (e) {
      console.error("[follow-up]", e);
    } finally {
      following = false;
    }
  }, 20_000).unref?.();
}
