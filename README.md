# CRM Novo

CRM com WhatsApp, Agente de IA e automações, multiempresa, com visual inspirado nos apps da Apple.
Construído a partir do mapeamento do sistema de referência (20/10/2026). Plano e matriz completos: `docs/`.

## Estrutura

```
apps/web         Next.js 15 (telas, API, server actions)
packages/db      Esquema Drizzle + migrações (PostgreSQL)
packages/core    Regras de negócio: autenticação, empresas, convites, permissões
docs/            Matriz de funcionalidades, permissões, decisões
```

O serviço `worker` (filas, follow-ups, IA, WhatsApp) entra na Fase 1.

## Rodar localmente

Requisitos: Node 22, pnpm 10, PostgreSQL 16.

```bash
pnpm install
cp .env.example apps/web/.env.local   # ajuste DATABASE_URL
DATABASE_URL=postgres://... pnpm db:migrate
DATABASE_URL=postgres://... MASTER_EMAIL=voce@email.com MASTER_PASSWORD='SenhaForte1' pnpm --filter @crm/core create-master
pnpm --filter @crm/web dev            # http://localhost:3000
```

## Testes

```bash
TEST_DATABASE_URL=postgres://.../crm_test pnpm test     # unitários e integração (banco real)
pnpm --filter @crm/web build && (cd apps/web && npx next start -p 3100 &)
cd apps/web && npx playwright test                       # ponta a ponta, computador e celular
```

## Implantação (Railway)

- Serviço `web` construído pelo `Dockerfile` (ver `railway.json`). Na inicialização aplica as migrações e sobe o servidor.
- Serviço `Postgres` do Railway; `DATABASE_URL` como referência.
- Variáveis: `DATABASE_URL`, `APP_URL`, `APP_NAME`, `SETUP_TOKEN` (só para o primeiro acesso), `RESEND_API_KEY` e `EMAIL_FROM` (opcional).
- Primeiro acesso: abra `APP_URL/setup?token=<SETUP_TOKEN>` e crie a conta Master. Depois apague a variável `SETUP_TOKEN`.
- Health check: `/api/health`.

## WhatsApp (Evolution API)

Variáveis no serviço web: `EVOLUTION_API_URL` e `EVOLUTION_API_KEY`. O CRM só opera instâncias com prefixo `crm_`
(ver docs/decisoes/0002-evolution-compartilhada.md).

Testes E2E usam uma Evolution falsa:

```bash
pnpm --filter @crm/core fake-evolution        # Evolution falsa em :3199 (chave: chave-teste) e IA falsa em :3198
cd apps/web && APP_URL=http://localhost:3100 EVOLUTION_API_URL=http://127.0.0.1:3199 EVOLUTION_API_KEY=chave-teste \
  ANTHROPIC_API_KEY=teste ANTHROPIC_BASE_URL=http://127.0.0.1:3198 npx next start -p 3100
npx playwright test
```

## Conversas

- Eventos da Evolution são gravados em `webhook_events` e processados na hora; se falharem, um reprocessador
  (em `apps/web/src/instrumentation.ts`) tenta de novo a cada 30 s, até 5 vezes.
- Tempo real: `pg_notify('crm_events')` + `/api/eventos` (Server-Sent Events).
- Mídias ficam em `message_media` (limite 16 MB por arquivo).
- Grupos e listas de transmissão são guardados como evento, mas não viram conversa.

## CRM

- Funil padrão "Funil de Vendas" e fontes são criados na primeira vez que a empresa abre o CRM.
- Quem escreve pela primeira vez no WhatsApp vira negociação na primeira etapa do funil padrão
  (não recria se a pessoa já teve negociação ganha ou perdida).
- Importar negociações (CRM → Importar) aceita o export do sistema antigo e o modelo; reimportar o export não duplica.

## Agente de IA

- Tela "Agente de IA" (admin/gestor): instruções, modelo, espera, histórico, simulador e importação do agente antigo.
- Respostas agendadas em `ai_jobs` (agrupa mensagens em sequência) e enviadas por um timer de 3 s (`instrumentation.ts`).
- Ferramentas da IA: transferir_para_humano, encerrar_atendimento e mover_etapa; buscar_catalogo e enviar_fotos quando há itens ativos no Catálogo; ver_horarios e marcar_visita quando a Agenda libera a IA.
- A IA pausa quando um atendente responde (pelo CRM ou pelo celular) e quando os créditos do mês acabam.
- 1 crédito = 1.000 tokens; limite por empresa no painel Master.

## Catálogo, agenda e rodízio

- Catálogo (`/catalogo`): itens com fotos no banco (`product_photos`), importação do `.json` do agente antigo ou CSV `titulo;descricao;valor`.
- Agenda (`/agenda`): expediente, duração e capacidade em `schedule_settings`; visitas em `appointments`. Horário fixo de Brasília (-03:00).
- Rodízio (`/equipe`) e telefone de aviso (`/conta`). Avisos vão para `notification_outbox` e saem por um timer de 5 s pela conexão de WhatsApp aberta da empresa. O link do aviso usa `APP_URL`.

## Follow-up e lembretes

- Follow-up (tela do Agente, `followup_settings`): timer de 60 s; só age quando a última mensagem foi da IA. Contador em `conversations.followup_count`, zerado quando o cliente escreve.
- Lembretes de visita (Agenda → Horários e IA): timer de 60 s; horas já tratadas ficam em `appointments.reminders_sent`.

## Painel (Início)

- `getDashboard` (packages/core/src/services/dashboard.ts): consultas SQL diretas, sem cache. Leads = negociações criadas no período; vendas = negociações ganhas com `closed_at` no período.
- Gestor (`reports.view`) vê a empresa ou uma pessoa; vendedor vê só os próprios números.

## Produtividade e áudio

- Respostas rápidas (`/respostas`), notas internas (`messages.internal`), tarefas (`/tarefas`, aviso por timer de 20 s).
- Anti-bloqueio: `reserveAutomatedSend` reserva a vez no número (`whatsapp_connections.next_automated_at`) e conta `messages.automation` do dia.
- Transcrição de áudio (opcional): `TRANSCRIBE_API_KEY`; para Groq, `TRANSCRIBE_BASE_URL=https://api.groq.com/openai/v1` e `TRANSCRIBE_MODEL=whisper-large-v3-turbo`. Sem essas variáveis usa OpenAI (`whisper-1`).

## Mensagens, campanhas e resumo

- Responder (`quoted`), editar (`/chat/updateMessage`) e apagar para todos (`/chat/deleteMessageForEveryone`) pela Evolution; edição/apagado do cliente chegam como `protocolMessage`.
- Mensagens agendadas (`scheduled_messages`) e campanhas (`campaigns`, `campaign_recipients`) saem pelo timer de 20 s; campanhas usam a mesma fila anti-bloqueio do follow-up. "SAIR" marca `contacts.opt_out`.
- Resumo do lead: `summarizeConversation` (modelo Haiku), guardado em `conversations.ai_summary`.

## Meta (anúncios e API de Conversões)

- Variáveis: `APP_SECRET` (obrigatória para guardar tokens; texto aleatório de 32+ caracteres). Opcionais: `META_GRAPH_URL`, `META_GRAPH_VERSION` (padrão v26.0).
- Lead de clique para WhatsApp: `parseAdReferral` (externalAdReply/conversionSource) grava `deals.ad_*` e `ctwa_clid`.
- API de Conversões: `queueCapiEvents` lê `deal_events` (created, stage scheduled/won) depois de ligar; `processCapi` envia (timer de 60 s).
- `backfillCapi` (botão Enviar também os últimos 7 dias): recua `capi_enabled_at` para 7 dias menos 2 h e chama `queueCapiEvents`; a fila só pega até 6 dias e 22 h para a Meta não recusar por idade.
- Botão de qualificação: `setDealQualification` grava em `deals.qualification` e põe `Qualified`/`Disqualified` em `capi_events` com `send_after` = agora + 5 min (desmarcar ou trocar apaga o pendente). `processCapi` só pega eventos com `send_after` vencido e não reenvia um QualifiedLead já enviado para a mesma negociação.
- Tela Anúncios: `getAdsReport` junta CRM com Insights (`act_<id>/insights`, level=ad).

## Fluxos

- `flows` (gatilho + passos em jsonb) e `flow_runs` (um por cliente/fluxo ativo; `trigger_key` evita disparo duplo).
- Gatilhos lidos de `deal_events` (created, stage com `toId`, tags com `added`) depois que o fluxo é ligado.
- `processFlows` roda no timer de 20 s; mensagens usam `reserveAutomatedSend` (anti-bloqueio) e a janela do follow-up.
- Mídia dos passos em `flow_media` (bytea, até 16 MB): `POST /api/fluxos/midia` e `GET /api/fluxos/midia/[id]`.
- Execução manual (`trigger_key` `manual:`): `/api/fluxos/[id]/iniciar` chama `processFlows({ runId })` na hora; envia até 10 passos seguidos com 1,2 s entre eles, `automation = 'flow_manual'` (fora do limite diário).
- Várias fotos: passo `media` de `kind: image` tem `extra` (até 9 a mais, total 10). O motor envia todas em seguida (1,2 s entre elas), legenda só na primeira; num fluxo automático o passo inteiro gasta uma vaga do anti-bloqueio.
- Duplicar: `duplicateFlow` copia gatilho, passos (as mídias são referenciadas, não copiadas) e opções, sempre desligado.

## Aparência, nome e logo da empresa

- Modo de cor: cookie `crm-tema` (`auto|claro|escuro`, `lib/theme.ts`); o layout raiz põe `light`/`dark` no `<html>`. `.light` desliga o bloco escuro do `prefers-color-scheme`; `:root.dark` força o escuro.
- Nome e logo: `services/branding.ts` (só admin ou Master). Logo em `organization_logos` (bytea, tipo conferido pela assinatura do arquivo, até 1 MB) e `organizations.logo_updated_at` como versão. `GET /api/empresa/[id]/logo?v=` é público (o celular busca o ícone sem login). O layout `(app)` usa o logo como ícone e o nome como título do app.

## Follow up e motivo da perda

- `deals.follow_up_on` (date, dia de Brasília) e `deals.follow_up_daily`; `setDealFollowUp` (ação `followup` em `/api/crm/negociacoes/[id]`). Filtro `followup=hoje|marcado` no quadro e na lista (`followUpCondition`): só abertas; hoje = diário ou data até hoje.
- `deals.lost_reason`: `moveDeal(..., lostReason)` grava ao ir para etapa de perda e apaga ao sair; `setDealLostReason` (ação `lost_reason`). Ganhar ou perder zera o follow up. Sugestões em `LOST_REASONS` (core) e `crm/deal-extras.tsx` (tela).
- Ações em massa `lost_reason` e `followup` em `bulkDeals`. O Quadro reusa a `BulkBar` da Lista (modo Selecionar; `POST /api/crm/lista/acoes` com `ids`).

## Lista do CRM e inatividade

- `listDeals` / `exportDealsCsv` / `bulkDeals` (services/deal-list.ts): mesmos filtros (`dealFilterInput`), lidos da URL em `api/crm/lista/filters.ts`.
- "Parada há" = `lastActivitySql`: maior entre a mudança de etapa e a última mensagem recebida do cliente.
- Regras de inatividade (`inactivity_rules`): `processInactivity` no timer de 5 min, até 50 movimentos por regra por rodada, via `moveDealSystem` (evento `stage` com `via`, que dispara fluxos de etapa).

## Etiquetas

- Tela `/etiquetas` (`etiquetas/tags-manager.tsx`), só admin/gestor. Serviço `services/tags.ts`: `listTagsWithUsage` (negociações, abertas, fluxos com gatilho na etiqueta, campanhas em andamento), `mergeTags` (move `deal_tags`, troca `flows.trigger_tag_id` e o `filter.tagIds` das campanhas, apaga as antigas) e `deleteTags` (desliga fluxos que começavam por ela).
- APIs: `GET/POST /api/etiquetas`, `POST /api/etiquetas/juntar`, `POST /api/etiquetas/apagar`. `/crm?ver=lista&etiqueta=<id>` abre a lista já filtrada.

## Velocidade das conversas

- `prefetchRecentMedia` (timer de 15 s): baixa da Evolution fotos, áudios e figurinhas dos últimos 2 dias que ainda não estão em `message_media` (até 6 por rodada; desiste depois de 3 falhas). Abrir a conversa não depende mais da Evolution.
- Mídia expirada: quando a Evolution responde 400/404/410 ao baixar (o link do WhatsApp expirou), grava `messages.media_gone_at` e não tenta mais; a conversa mostra "Foto expirou no WhatsApp". O pré-carregamento cobre os últimos 7 dias.
- Navegador: conversas abertas ficam em cache (`threadCache`); reabrir mostra na hora e atualiza por trás. Passar o mouse ou tocar na conversa já começa a busca, e o clique aproveita.
- A primeira lista vem pronta do servidor (sem buscar de novo ao abrir a tela). `GET /api/conversas/[id]` faz as consultas em paralelo.
- Menu: ícone pulsa enquanto a tela clicada carrega (`useLinkStatus`). Não usar `loading.tsx` no grupo `(app)`: trava a troca de filtro por URL no Início.

## Senha e avisos no navegador

- Esqueci minha senha (`services/password.ts`): link por WhatsApp (`users.phone`) usando uma conexão aberta de uma empresa da pessoa; tabela `password_resets` guarda só o hash. Páginas `/esqueci-senha` e `/redefinir-senha?t=`.
- Aviso no navegador: `storeParsedMessage` emite o evento `inbound` (responsável, nome, prévia); `/api/eventos` só repassa para quem pode ver a conversa; `components/notifier.tsx` toca o som (WebAudio), mostra a notificação e conta no título.

## Monitor do WhatsApp

- `monitorConnections` (timer de 2 min) chama `connectionState` de cada conexão ativa que já conectou; guarda `down_since`, `down_alerted_at` e `check_failed_since`. Avisa uma vez por queda depois de 2 min (evento `connection_down`, aviso por outra conexão para admin/gestor). Empresas com status `suspended` ficam de fora.
- `connectionAlerts` alimenta a faixa vermelha (`components/connection-banner.tsx`).
- Tempo real no navegador: uma única conexão SSE por aba (`lib/live.ts`), compartilhada por faixa, avisos, quadro e conversas.
- Backup: o plano Hobby do Railway não tem backup de volume; no Pro, ligar Daily/Weekly na aba Backups do Postgres.

## Celular e mensagens

- App instalável (PWA): `app/manifest.ts`, ícones em `public/icons`, `public/sw.js` mínimo (sem cache). Conta mostra como instalar.
- Áudio gravado (`lib/voice.ts`, MediaRecorder) vai pelo mesmo envio de arquivo; tipo áudio usa `sendWhatsAppAudio` (mensagem de voz).
- `#periodo-dia` (`fillDayPeriod` em `core/src/text.ts`) é trocado na hora do envio em `sendMessage` e `sendAiMessage`.
- Agendadas: `updateScheduled` (PATCH `/api/agendadas/[id]`), lista por conversa em GET `/api/conversas/[id]/agendar`.
- Conversas: filtro `etapa` (id da etapa ou `none`).
- Teclado no celular: `lib/viewport.ts` (`useVisualViewport`) grava `--vvh`/`--vvt` com a área visível e trava a rolagem do fundo enquanto a conversa está aberta; com teclado aberto põe `kb-open` no `<html>` (tira a folga da barrinha do iPhone via `.kb-tight`) e uma faixa sólida abaixo da conversa cobre o fundo atrás da barra translúcida do teclado do iOS; `interactiveWidget: resizes-content` no viewport (Android).
- Campos de texto ficam com 16px abaixo de 768px (regra fora de camada em `globals.css`, vence as classes do Tailwind).
- Menu (`components/shell.tsx`): itens com `primary` ficam fixos; os outros têm `group` e aparecem em categorias recolhíveis. Abertas ficam em `localStorage` (`crm.menu.abertos`); a da rota atual abre sozinha. E2E abre telas do menu por `e2e/menu.ts` (`openFromMenu`).
