"use client";

import {
  AlertCircle,
  Bot,
  Check,
  CheckCheck,
  ChevronLeft,
  Clock,
  FileText,
  ImageOff,
  MapPin,
  MessageSquarePlus,
  Mic,
  MoreHorizontal,
  Paperclip,
  Plus,
  Search,
  SendHorizontal,
  StickyNote,
  Trash2,
  User,
  Workflow,
  X,
  Zap,
} from "lucide-react";
import Link from "next/link";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Qualification, QualifyButtons } from "@/components/qualify";
import { Avatar, Badge, Button, cx, Field, Input, Notice, Select } from "@/components/ui";
import { contactLabel, dayKey, dayLabel, formatPhone, listTime, messageTime, toBrInput } from "@/lib/format";
import { subscribeLive } from "@/lib/live";
import { useVisualViewport } from "@/lib/viewport";
import { mmss, useVoiceRecorder } from "@/lib/voice";
import { DealPanel } from "../crm/board";
import { FollowUpBadge } from "../crm/deal-extras";

type Filter = "open" | "unread" | "mine" | "closed" | "all";
type Conv = {
  id: string;
  status: "open" | "closed";
  unreadCount: number;
  lastMessageAt: string | null;
  lastMessagePreview: string | null;
  lastMessageFromMe: boolean | null;
  contactId: string;
  contactName: string | null;
  contactPushName: string | null;
  contactPhone: string | null;
  connectionId: string;
  connectionName: string;
  connectionPhone: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  aiPaused: boolean;
  aiPausedReason: string | null;
  aiSummary: LeadSummary | null;
  aiSummaryAt: string | null;
};
type Msg = {
  id: string;
  direction: "in" | "out";
  type: "text" | "image" | "audio" | "video" | "document" | "sticker" | "location" | "contact" | "other";
  body: string | null;
  mediaMime: string | null;
  mediaName: string | null;
  mediaGone?: boolean;
  status: "pending" | "sent" | "delivered" | "read" | "failed";
  error: string | null;
  sentAt: string;
  sentByName: string | null;
  sentByAi: boolean;
  internal: boolean;
  transcript: string | null;
  editedAt: string | null;
  deletedAt: string | null;
  automation: string | null;
  quoted: { body: string | null; type: Msg["type"]; fromMe: boolean } | null;
  canEdit: boolean;
  canDelete: boolean;
};
type Scheduled = { id: string; body: string; sendAt: string; createdByName: string | null };
type LeadSummary = {
  resumo: string;
  interesse: string | null;
  temperatura: "quente" | "morno" | "frio";
  nota: number;
  proximoPasso: string | null;
  objecoes: string | null;
};
type QuickReply = { id: string; shortcut: string; body: string };

/** Recursos extras da caixa de entrada (respostas rápidas, transcrição). */
const Extras = createContext<{
  quickReplies: QuickReply[];
  sttEnabled: boolean;
  aiEnabled: boolean;
  flows?: { id: string; name: string; active?: boolean }[];
}>({
  quickReplies: [],
  sttEnabled: false,
  aiEnabled: false,
});

const AUTOMATION_LABEL: Record<string, string> = {
  followup: "Follow-up",
  reminder: "Lembrete",
  campaign: "Campanha",
  flow: "Fluxo",
  flow_manual: "Fluxo",
};

function snippet(m: { body: string | null; type: Msg["type"] }) {
  if (m.body) return m.body.length > 120 ? `${m.body.slice(0, 120)}…` : m.body;
  const labels: Record<string, string> = {
    image: "Foto",
    audio: "Áudio",
    video: "Vídeo",
    document: "Documento",
    sticker: "Figurinha",
    location: "Localização",
    contact: "Contato",
  };
  return labels[m.type] ?? "Mensagem";
}

function fillReply(body: string, contactName: string) {
  const first = contactName.trim().split(/\s+/)[0] ?? "";
  const name = /^[\p{L}'-]{2,}$/u.test(first) ? first : "";
  return body
    .replace(/\{nome\}/gi, name)
    .replace(/ +([!,.?])/g, "$1")
    .replace(/ {2,}/g, " ")
    .trim();
}
type Connection = { id: string; name: string; phone: string | null; status: string };
type DealChip = {
  id: string;
  number: number;
  stageName: string;
  stageColor: string;
  pipelineId: string;
  pipelineName: string;
  qualification: Qualification;
  qualificationReason: string | null;
  interest: string | null;
  followUpOn?: string | null;
  followUpDaily?: boolean;
};
type FlowRun = {
  id: string;
  flowName: string;
  stepIndex: number;
  totalSteps: number;
  nextAt: string;
  next: string;
};
type ThreadData = {
  conversation: Conv;
  messages: Msg[];
  deal: DealChip | null;
  scheduled: Scheduled[];
  runs: FlowRun[];
};
type Person = { id: string; name: string };

const FILTERS: { id: Filter; label: string }[] = [
  { id: "open", label: "Abertas" },
  { id: "unread", label: "Não lidas" },
  { id: "mine", label: "Minhas" },
  { id: "closed", label: "Fechadas" },
  { id: "all", label: "Todas" },
];

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const r = await fetch(url, { cache: "no-store", ...init });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Erro inesperado.");
  return j as T;
}

export function Inbox({
  initial,
  initialSelected,
  connections,
  people,
  me,
  canViewAll,
  canManageConnections,
  agentActive,
  quickReplies = [],
  sttEnabled = false,
  aiEnabled = false,
  flows = [],
  pipelines = [],
  dealCtx,
}: {
  initial: Conv[];
  initialSelected: string | null;
  connections: Connection[];
  people: Person[];
  me: { id: string; name: string };
  canViewAll: boolean;
  canManageConnections: boolean;
  agentActive: boolean;
  quickReplies?: QuickReply[];
  sttEnabled?: boolean;
  aiEnabled?: boolean;
  flows?: { id: string; name: string; active?: boolean }[];
  pipelines?: { id: string; name: string; stages: { id: string; name: string }[] }[];
  /** Para abrir a negociação sem sair da conversa. */
  dealCtx?: {
    sources: { id: string; name: string }[];
    tags: { id: string; name: string; color: string; kind: "organize" | "dispatch" }[];
    canReassign: boolean;
    canDelete: boolean;
    showValues: boolean;
  };
}) {
  const extras = useMemo(
    () => ({ quickReplies, sttEnabled, aiEnabled, flows }),
    [quickReplies, sttEnabled, aiEnabled, flows],
  );
  const [filter, setFilter] = useState<Filter>("open");
  const [q, setQ] = useState("");
  const [stageId, setStageId] = useState("");
  const [dealOpen, setDealOpen] = useState<string | null>(null);
  const [list, setList] = useState<Conv[]>(initial);
  const [selected, setSelected] = useState<string | null>(initialSelected);
  const [thread, setThread] = useState<ThreadData | null>(null);
  const [threadError, setThreadError] = useState<string | null>(null);
  const [showNew, setShowNew] = useState(false);
  const [live, setLive] = useState(false);
  const selectedRef = useRef(selected);
  selectedRef.current = selected;

  const listReq = useRef(0);
  const loadList = useCallback(async () => {
    const p = new URLSearchParams({ filter });
    if (q.trim()) p.set("q", q.trim());
    if (stageId) p.set("etapa", stageId);
    const reqId = ++listReq.current;
    try {
      const l = await api<Conv[]>(`/api/conversas?${p}`);
      if (reqId === listReq.current) setList(l);
    } catch {
      // mantém a lista anterior
    }
  }, [filter, q, stageId]);

  // Conversas já abertas ficam guardadas: reabrir mostra na hora e atualiza por trás.
  const threadCache = useRef(new Map<string, ThreadData>());
  // Ao passar o dedo/mouse na conversa já começa a buscar; o clique aproveita essa busca.
  const prefetching = useRef(new Map<string, Promise<ThreadData>>());
  const prefetchThread = useCallback((id: string) => {
    if (threadCache.current.has(id) || prefetching.current.has(id)) return;
    const p = api<ThreadData>(`/api/conversas/${id}`);
    prefetching.current.set(id, p);
    p.then((t) => {
      if (!threadCache.current.has(id)) threadCache.current.set(id, t);
    })
      .catch(() => {})
      .finally(() => prefetching.current.delete(id));
  }, []);
  const loadThread = useCallback(async (id: string, reusePrefetch = false) => {
    try {
      const pending = reusePrefetch ? prefetching.current.get(id) : undefined;
      const t = await (pending ?? api<ThreadData>(`/api/conversas/${id}`));
      threadCache.current.set(id, t);
      if (selectedRef.current !== id) return;
      setThread(t);
      setThreadError(null);
      if (t.conversation.unreadCount > 0) {
        await api(`/api/conversas/${id}/acoes`, { method: "POST", body: JSON.stringify({ action: "read" }) });
      }
    } catch (e) {
      if (selectedRef.current === id) setThreadError((e as Error).message);
    }
  }, []);

  // Lista: recarrega ao trocar filtro/busca (a primeira já veio pronta do servidor).
  const firstList = useRef(true);
  useEffect(() => {
    if (firstList.current) {
      firstList.current = false;
      return;
    }
    const t = setTimeout(loadList, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [loadList, q]);

  // Conversa selecionada: carrega e mantém a URL (?c=) para poder recarregar a página.
  useEffect(() => {
    const url = new URL(window.location.href);
    if (selected) url.searchParams.set("c", selected);
    else url.searchParams.delete("c");
    window.history.replaceState(null, "", url);
    setThread(selected ? (threadCache.current.get(selected) ?? null) : null);
    setThreadError(null);
    if (selected) loadThread(selected, true);
  }, [selected, loadThread]);

  // Tempo real.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const off = subscribeLive((raw) => {
      const ev = raw as { t: string; c: string | null };
      if (ev.t === "inbound" || ev.t === "connection_down") return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        loadList();
        if (selectedRef.current && (!ev.c || ev.c === selectedRef.current)) loadThread(selectedRef.current);
      }, 150);
    }, setLive);
    return () => {
      off();
      if (timer) clearTimeout(timer);
    };
  }, [loadList, loadThread]);

  const noConnection = connections.length === 0;
  useVisualViewport(!!selected);

  return (
    <Extras.Provider value={extras}>
      <div className="md:-mx-4 md:-mt-4">
        <div className="flex overflow-hidden md:h-[calc(100dvh-6rem)] md:rounded-[var(--radius-card)] md:bg-surface">
          {/* Lista */}
          <section
            className={cx("flex w-full flex-col md:w-[360px] md:shrink-0 md:border-r md:border-separator")}
            aria-label="Lista de conversas"
          >
            <div className="space-y-3 pb-3 md:p-4">
              <div className="flex items-center justify-between">
                <h1 className="large-title md:text-[28px]">Conversas</h1>
                <div className="flex items-center gap-2">
                  <span
                    className={cx("h-2 w-2 rounded-full", live ? "bg-ok" : "bg-ink-3")}
                    title={live ? "Atualizando em tempo real" : "Reconectando…"}
                  />
                  <button
                    type="button"
                    onClick={() => setShowNew(true)}
                    disabled={noConnection}
                    className="rounded-full p-2 text-accent hover:bg-accent-soft disabled:opacity-40"
                    aria-label="Nova conversa"
                    title="Nova conversa"
                  >
                    <MessageSquarePlus size={22} />
                  </button>
                </div>
              </div>
              <div className="flex gap-2">
                <div className="relative min-w-0 flex-1">
                  <Search
                    size={16}
                    className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
                  />
                  <Input
                    value={q}
                    onChange={(e) => setQ(e.target.value)}
                    placeholder="Buscar"
                    className="h-10 pl-9 md:h-9"
                    aria-label="Buscar conversas"
                  />
                </div>
                {pipelines.some((p) => p.stages.length) && (
                  <Select
                    aria-label="Etapa do CRM"
                    value={stageId}
                    onChange={(e) => setStageId(e.target.value)}
                    className={cx(
                      "h-10 w-[38%] shrink-0 text-[14px] md:h-9",
                      stageId && "bg-accent-soft text-accent",
                    )}
                  >
                    <option value="">Etapa: todas</option>
                    <option value="none">Sem negociação aberta</option>
                    {pipelines.map((p) =>
                      pipelines.length > 1 ? (
                        <optgroup key={p.id} label={p.name}>
                          {p.stages.map((st) => (
                            <option key={st.id} value={st.id}>
                              {st.name}
                            </option>
                          ))}
                        </optgroup>
                      ) : (
                        p.stages.map((st) => (
                          <option key={st.id} value={st.id}>
                            {st.name}
                          </option>
                        ))
                      ),
                    )}
                  </Select>
                )}
              </div>
              <div className="scrollbar-none -mx-1 flex gap-1 overflow-x-auto px-1" role="tablist">
                {FILTERS.map((f) => (
                  <button
                    key={f.id}
                    type="button"
                    role="tab"
                    aria-selected={filter === f.id}
                    onClick={() => setFilter(f.id)}
                    className={cx(
                      "h-8 shrink-0 rounded-full px-3 text-[13px] font-medium",
                      filter === f.id ? "bg-ink text-bg" : "bg-fill text-ink-2 hover:bg-fill-strong",
                    )}
                  >
                    {f.label}
                  </button>
                ))}
              </div>
            </div>

            {noConnection && (
              <div className="px-1 pb-3 md:px-4">
                <Notice tone="accent">
                  Nenhum WhatsApp conectado.{" "}
                  {canManageConnections ? (
                    <Link href="/conexoes" className="font-semibold underline">
                      Conectar agora
                    </Link>
                  ) : (
                    "Peça ao administrador para conectar."
                  )}
                </Notice>
              </div>
            )}

            <ul className="flex-1 divide-y divide-separator overflow-y-auto rounded-[var(--radius-card)] bg-surface md:rounded-none">
              {list.length === 0 && (
                <li className="px-6 py-12 text-center text-[15px] text-ink-2">
                  {q ? "Nada encontrado." : "Nenhuma conversa aqui."}
                </li>
              )}
              {list.map((c) => (
                <li key={c.id}>
                  <button
                    type="button"
                    data-testid="conversation-item"
                    onClick={() => setSelected(c.id)}
                    onPointerEnter={() => prefetchThread(c.id)}
                    onPointerDown={() => prefetchThread(c.id)}
                    className={cx(
                      "flex w-full items-center gap-3 px-4 py-3 text-left transition-colors",
                      selected === c.id ? "bg-accent-soft" : "hover:bg-fill",
                    )}
                  >
                    <Avatar name={contactLabel(c)} size={44} />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          className={cx(
                            "truncate text-[16px]",
                            c.unreadCount > 0 ? "font-semibold" : "font-medium",
                          )}
                        >
                          {contactLabel(c)}
                        </span>
                        <span
                          className={cx(
                            "shrink-0 text-[12px]",
                            c.unreadCount > 0 ? "text-accent" : "text-ink-3",
                          )}
                        >
                          {listTime(c.lastMessageAt)}
                        </span>
                      </span>
                      <span className="mt-0.5 flex items-center gap-2">
                        <span className="min-w-0 flex-1 truncate text-[14px] text-ink-2">
                          {c.lastMessageFromMe ? "Você: " : ""}
                          {c.lastMessagePreview || "Sem mensagens"}
                        </span>
                        {c.unreadCount > 0 && (
                          <span className="flex h-5 min-w-5 items-center justify-center rounded-full bg-accent px-1.5 text-[12px] font-semibold text-white">
                            {c.unreadCount}
                          </span>
                        )}
                      </span>
                      <span className="mt-1 flex items-center gap-1.5 text-[12px] text-ink-3">
                        <span className="truncate">{c.connectionName}</span>
                        <span>·</span>
                        <span className="truncate">{c.assignedUserName ?? "Sem responsável"}</span>
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>

          {/* Conversa */}
          <section
            className={cx(
              "min-w-0 flex-1 flex-col bg-bg md:flex md:bg-surface",
              selected
                ? "fixed inset-x-0 top-[var(--vvt,0px)] z-40 flex h-[var(--vvh,100dvh)] after:absolute after:inset-x-0 after:top-full after:h-[60vh] after:bg-surface md:static md:z-auto md:h-auto md:after:hidden"
                : "hidden",
            )}
            aria-label="Conversa"
          >
            {!selected && (
              <div className="hidden flex-1 items-center justify-center text-[15px] text-ink-3 md:flex">
                Escolha uma conversa
              </div>
            )}
            {selected && (
              <Thread
                key={selected}
                id={selected}
                thread={thread}
                error={threadError}
                me={me}
                people={people}
                canViewAll={canViewAll}
                agentActive={agentActive}
                onOpenDeal={dealCtx ? setDealOpen : undefined}
                onBack={() => setSelected(null)}
                onChanged={() => {
                  loadThread(selected);
                  loadList();
                }}
              />
            )}
          </section>
        </div>

        {dealOpen && dealCtx && (
          <DealPanel
            id={dealOpen}
            board={{
              stages:
                pipelines.find((p) => p.id === thread?.deal?.pipelineId)?.stages ??
                pipelines.flatMap((p) => p.stages),
              showValues: dealCtx.showValues,
            }}
            people={people}
            sources={dealCtx.sources}
            tags={dealCtx.tags}
            me={me.id}
            canReassign={dealCtx.canReassign}
            canDelete={dealCtx.canDelete}
            onClose={() => setDealOpen(null)}
            onChanged={() => {
              if (selected) loadThread(selected);
              loadList();
            }}
          />
        )}
        {showNew && (
          <NewConversation
            connections={connections}
            onClose={() => setShowNew(false)}
            onStarted={(id) => {
              setShowNew(false);
              setFilter("open");
              setSelected(id);
              loadList();
            }}
          />
        )}
      </div>
    </Extras.Provider>
  );
}

function Thread({
  id,
  thread,
  error,
  me,
  people,
  canViewAll,
  agentActive,
  onOpenDeal,
  onBack,
  onChanged,
}: {
  onOpenDeal?: (dealId: string) => void;
  id: string;
  thread: ThreadData | null;
  error: string | null;
  me: { id: string; name: string };
  people: Person[];
  canViewAll: boolean;
  agentActive: boolean;
  onBack: () => void;
  onChanged: () => void;
}) {
  const bottom = useRef<HTMLDivElement>(null);
  const count = thread?.messages.length ?? 0;
  const [actionError, setActionError] = useState<string | null>(null);
  const [replyTo, setReplyTo] = useState<Msg | null>(null);
  const [editing, setEditing] = useState<Msg | null>(null);
  // Trocou de conversa: limpa resposta/edição em andamento.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reage só à troca de conversa
  useEffect(() => {
    setReplyTo(null);
    setEditing(null);
  }, [id]);

  // Abriu a conversa: vai direto para o fim. Chegou mensagem nova: desce suave (se já estava perto do fim).
  const shownId = useRef<string | null>(null);
  // biome-ignore lint/correctness/useExhaustiveDependencies: reage à quantidade e à troca de conversa
  useEffect(() => {
    if (!count) return;
    const box = bottom.current?.parentElement;
    if (shownId.current !== id) {
      shownId.current = id;
      bottom.current?.scrollIntoView({ block: "end" });
      return;
    }
    const near = box ? box.scrollHeight - box.scrollTop - box.clientHeight < 240 : true;
    if (near) bottom.current?.scrollIntoView({ block: "end", behavior: "smooth" });
  }, [count, id]);
  // Mensagens já mostradas nesta conversa: só as que chegarem depois entram com animação.
  const seen = useRef<{ id: string | null; ids: Set<string> }>({ id: null, ids: new Set() });
  if (seen.current.id !== id && thread) {
    seen.current = { id, ids: new Set(thread.messages.map((m) => m.id)) };
  }
  // Teclado abriu/fechou no celular: se estava no fim, continua mostrando a última mensagem.
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    let atEnd = true;
    const box = () => bottom.current?.parentElement;
    const track = () => {
      const b = box();
      if (b) atEnd = b.scrollHeight - b.scrollTop - b.clientHeight < 80;
    };
    const onResize = () => {
      if (atEnd) bottom.current?.scrollIntoView({ block: "end" });
    };
    const b = box();
    b?.addEventListener("scroll", track, { passive: true });
    vv.addEventListener("resize", onResize);
    return () => {
      b?.removeEventListener("scroll", track);
      vv.removeEventListener("resize", onResize);
    };
  }, []);

  async function act(body: Record<string, unknown>) {
    setActionError(null);
    try {
      await api(`/api/conversas/${id}/acoes`, { method: "POST", body: JSON.stringify(body) });
      onChanged();
    } catch (e) {
      setActionError((e as Error).message);
    }
  }

  const c = thread?.conversation;
  const groups = useMemo(() => {
    const out: { key: string; label: string; items: Msg[] }[] = [];
    for (const m of thread?.messages ?? []) {
      const k = dayKey(m.sentAt);
      const last = out.at(-1);
      if (last?.key === k) last.items.push(m);
      else out.push({ key: k, label: dayLabel(m.sentAt), items: [m] });
    }
    return out;
  }, [thread?.messages]);

  return (
    <>
      <header className="material flex items-center gap-3 border-b border-separator px-3 py-2.5 pt-[max(0.625rem,env(safe-area-inset-top))] md:px-5">
        <button
          type="button"
          onClick={onBack}
          className="rounded-full p-1 text-accent md:hidden"
          aria-label="Voltar"
        >
          <ChevronLeft size={26} />
        </button>
        {c ? (
          <>
            <Avatar name={contactLabel(c)} size={38} />
            <div className="min-w-0 flex-1">
              <p className="truncate text-[16px] font-semibold" data-testid="thread-title">
                {contactLabel(c)}
              </p>
              <p className="truncate text-[12px] text-ink-2">
                {formatPhone(c.contactPhone)} · {c.connectionName}
              </p>
              {thread?.deal && (
                <Link
                  href={`/crm?n=${thread.deal.id}`}
                  onClick={(e) => {
                    if (!onOpenDeal || !thread.deal) return;
                    e.preventDefault();
                    onOpenDeal(thread.deal.id);
                  }}
                  className="mt-0.5 inline-flex max-w-full items-center gap-1.5 truncate text-[12px] font-medium text-accent"
                  data-testid="deal-chip"
                  title="Abrir a negociação"
                >
                  <span
                    className="h-2 w-2 shrink-0 rounded-full"
                    style={{ background: thread.deal.stageColor }}
                  />
                  <span className="truncate">
                    {thread.deal.pipelineName} · {thread.deal.stageName}
                    {thread.deal.interest ? ` · ${thread.deal.interest}` : ""}
                  </span>
                </Link>
              )}
              {thread?.deal && (thread.deal.followUpDaily || thread.deal.followUpOn) && (
                <div className="mt-0.5">
                  <FollowUpBadge
                    on={thread.deal.followUpOn ?? null}
                    daily={!!thread.deal.followUpDaily}
                    size="sm"
                  />
                </div>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {canViewAll ? (
                <Select
                  aria-label="Responsável"
                  value={c.assignedUserId ?? ""}
                  onChange={(e) => act({ action: "assign", userId: e.target.value || null })}
                  className="hidden h-8 w-40 text-[13px] sm:block"
                >
                  <option value="">Sem responsável</option>
                  {people.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.name}
                    </option>
                  ))}
                </Select>
              ) : c.assignedUserId !== me.id ? (
                <Button size="sm" variant="secondary" onClick={() => act({ action: "take" })}>
                  <User size={14} /> Puxar para mim
                </Button>
              ) : (
                <Badge tone="accent">Sua</Badge>
              )}
              {c.status === "open" ? (
                <Button size="sm" variant="secondary" onClick={() => act({ action: "close" })}>
                  Fechar
                </Button>
              ) : (
                <Button size="sm" variant="secondary" onClick={() => act({ action: "open" })}>
                  Reabrir
                </Button>
              )}
            </div>
          </>
        ) : (
          <div className="flex-1 text-[15px] text-ink-3">{error ?? "Carregando…"}</div>
        )}
      </header>

      {c && agentActive && (
        <div
          className={cx(
            "flex items-center gap-2 border-b border-separator px-4 py-1.5 text-[13px]",
            c.aiPaused ? "bg-fill text-ink-2" : "bg-accent-soft text-accent",
          )}
          data-testid="ai-bar"
        >
          <Bot size={15} />
          <span className="min-w-0 flex-1 truncate">
            {c.aiPaused
              ? `IA pausada${c.aiPausedReason ? `: ${c.aiPausedReason}` : ""}`
              : "IA respondendo esta conversa"}
          </span>
          <button
            type="button"
            className="shrink-0 font-semibold underline"
            onClick={() => act({ action: c.aiPaused ? "ai_on" : "ai_off" })}
          >
            {c.aiPaused ? "Religar IA" : "Pausar IA"}
          </button>
        </div>
      )}

      {c && (
        <SummaryBar
          conv={c}
          onChanged={onChanged}
          lead={
            thread?.deal ? (
              <>
                <span className="shrink-0 text-ink-3">Lead:</span>
                <QualifyButtons
                  compact
                  dealId={thread.deal.id}
                  value={thread.deal.qualification}
                  reason={thread.deal.qualificationReason}
                  onChanged={onChanged}
                />
              </>
            ) : null
          }
        />
      )}

      {actionError && (
        <div className="px-4 pt-3">
          <Notice>{actionError}</Notice>
        </div>
      )}

      <div
        className="flex-1 overflow-y-auto overscroll-contain bg-bg px-3 py-4 md:px-6"
        data-testid="thread-messages"
      >
        {c && thread?.messages.length === 0 && (
          <p className="mt-10 text-center text-[14px] text-ink-3">
            Nenhuma mensagem ainda. Mande a primeira.
          </p>
        )}
        {groups.map((g) => (
          <div key={g.key}>
            <div className="my-3 flex justify-center">
              <span className="rounded-full bg-fill px-3 py-1 text-[12px] font-medium text-ink-2">
                {g.label}
              </span>
            </div>
            {g.items.map((m, i) => {
              const prev = g.items[i - 1];
              const next = g.items[i + 1];
              const first = !prev || !sameRun(prev, m);
              const last = !next || !sameRun(m, next);
              const fresh = !seen.current.ids.has(m.id);
              if (fresh) seen.current.ids.add(m.id);
              return (
                <Bubble
                  key={m.id}
                  m={m}
                  first={first}
                  last={last}
                  fresh={fresh}
                  onRetry={onChanged}
                  onReply={() => {
                    setEditing(null);
                    setReplyTo(m);
                  }}
                  onEdit={() => {
                    setReplyTo(null);
                    setEditing(m);
                  }}
                  onError={setActionError}
                />
              );
            })}
          </div>
        ))}
        <div ref={bottom} />
      </div>

      {c && (
        <Composer
          key={id}
          id={id}
          contactName={contactLabel(c)}
          onSent={onChanged}
          replyTo={replyTo}
          editing={editing}
          onCancel={() => {
            setReplyTo(null);
            setEditing(null);
          }}
          scheduled={thread?.scheduled ?? []}
          runs={thread?.runs ?? []}
        />
      )}
    </>
  );
}

function StatusIcon({ s }: { s: Msg["status"] }) {
  if (s === "pending") return <Clock size={13} aria-label="Enviando" />;
  if (s === "sent") return <Check size={14} aria-label="Enviada" />;
  if (s === "delivered") return <CheckCheck size={14} aria-label="Entregue" />;
  if (s === "read") return <CheckCheck size={14} className="text-[#7cc4ff]" aria-label="Lida" />;
  return <AlertCircle size={14} aria-label="Falhou" />;
}

/** Mídia que o WhatsApp não entrega mais (link expirou): aviso no lugar da imagem quebrada. */
function MediaGone({ m, out }: { m: Msg; out: boolean }) {
  const what =
    m.type === "audio"
      ? "Áudio"
      : m.type === "video"
        ? "Vídeo"
        : m.type === "document"
          ? "Documento"
          : "Foto";
  return (
    <p
      className={cx(
        "flex items-center gap-2 rounded-xl px-3 py-2 text-[13px]",
        out ? "bg-white/15" : "bg-fill text-ink-2",
      )}
      data-testid="midia-expirada"
    >
      <ImageOff size={16} className="shrink-0" />
      {what} expirou no WhatsApp
    </p>
  );
}

function Media({ m, out }: { m: Msg; out: boolean }) {
  const src = `/api/mensagens/${m.id}/midia`;
  const [broken, setBroken] = useState(false);
  if (m.mediaGone || broken) return <MediaGone m={m} out={out} />;
  if (m.type === "image" || m.type === "sticker")
    return (
      <a href={src} target="_blank" rel="noreferrer" className="block">
        {/* biome-ignore lint/performance/noImgElement: mídia autenticada servida pela API */}
        <img
          src={src}
          alt={m.body ?? "Imagem"}
          loading="lazy"
          decoding="async"
          onError={() => setBroken(true)}
          className={cx(
            "rounded-xl object-cover",
            m.type === "sticker" ? "h-32 w-32" : "max-h-72 w-full min-w-40",
          )}
        />
      </a>
    );
  if (m.type === "video")
    return (
      // biome-ignore lint/a11y/useMediaCaption: vídeo enviado pelo contato, sem legenda disponível
      <video
        src={src}
        controls
        preload="metadata"
        onError={() => setBroken(true)}
        className="max-h-72 w-full rounded-xl"
      />
    );
  if (m.type === "audio") return <AudioMessage m={m} src={src} out={out} />;
  if (m.type === "document")
    return (
      <a
        href={`${src}?baixar=1`}
        className={cx("flex items-center gap-2 rounded-xl px-3 py-2", out ? "bg-white/15" : "bg-surface")}
      >
        <FileText size={20} />
        <span className="truncate text-[14px] font-medium">{m.mediaName ?? "Documento"}</span>
      </a>
    );
  if (m.type === "location" && m.body)
    return (
      <a
        href={`https://www.google.com/maps?q=${encodeURIComponent(m.body)}`}
        target="_blank"
        rel="noreferrer"
        className="flex items-center gap-2 underline"
      >
        <MapPin size={16} /> Ver localização
      </a>
    );
  return null;
}

function AudioMessage({ m, src, out }: { m: Msg; src: string; out: boolean }) {
  const { sttEnabled } = useContext(Extras);
  const [text, setText] = useState(m.transcript);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  return (
    <div>
      {/* biome-ignore lint/a11y/useMediaCaption: a transcrição aparece logo abaixo */}
      <audio src={src} controls preload="none" className="w-64 max-w-full" />
      {text ? (
        <p
          className={cx("mt-1 text-[14px] italic", out ? "text-white/90" : "text-ink-2")}
          data-testid="transcricao"
        >
          “{text}”
        </p>
      ) : sttEnabled ? (
        <button
          type="button"
          disabled={busy}
          onClick={async () => {
            setBusy(true);
            setErr(null);
            try {
              const r = await api<{ text: string | null }>(`/api/mensagens/${m.id}/transcrever`, {
                method: "POST",
              });
              setText(r.text);
            } catch (e) {
              setErr((e as Error).message);
            } finally {
              setBusy(false);
            }
          }}
          className="mt-1 text-[13px] font-semibold underline"
        >
          {busy ? "Transcrevendo..." : "Transcrever"}
        </button>
      ) : null}
      {err && <p className="mt-1 text-[12px]">{err}</p>}
    </div>
  );
}

const TEMP: Record<LeadSummary["temperatura"], { label: string; cls: string }> = {
  quente: { label: "Quente", cls: "bg-danger-soft text-danger" },
  morno: { label: "Morno", cls: "bg-warn-soft text-warn" },
  frio: { label: "Frio", cls: "bg-fill text-ink-2" },
};

/** Faixa abaixo do cabeçalho: qualificação do lead e resumo da IA na mesma linha. */
function SummaryBar({ conv, onChanged, lead }: { conv: Conv; onChanged: () => void; lead: ReactNode }) {
  const { aiEnabled } = useContext(Extras);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const s = conv.aiSummary;
  if (!aiEnabled && !s && !lead) return null;
  async function run() {
    setBusy(true);
    setErr(null);
    try {
      await api(`/api/conversas/${conv.id}/resumo`, { method: "POST" });
      setOpen(true);
      onChanged();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="border-b border-separator px-3 py-1.5 text-[13px] md:px-4" data-testid="resumo-ia">
      <div className="flex items-center gap-2">
        {lead && <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">{lead}</div>}
        {lead && (aiEnabled || s) && <span className="h-5 w-px shrink-0 bg-separator" />}
        {!aiEnabled && !s ? (
          <span className="flex-1" />
        ) : s ? (
          <button
            type="button"
            onClick={() => setOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-2 text-left"
          >
            <span
              className={cx(
                "shrink-0 rounded-full px-2 py-0.5 text-[11px] font-semibold",
                TEMP[s.temperatura].cls,
              )}
            >
              {TEMP[s.temperatura].label} · {s.nota}/10
            </span>
            <span className="truncate text-ink-2">{s.interesse ?? s.resumo}</span>
          </button>
        ) : (
          <span className={cx("flex-1 text-ink-3", !!lead && "invisible sm:visible")}>Sem resumo da IA</span>
        )}
        {aiEnabled && (
          <button
            type="button"
            disabled={busy}
            onClick={run}
            className="-my-1 shrink-0 py-1.5 font-semibold text-accent"
          >
            {busy ? "Resumindo..." : s ? "Atualizar" : "Resumir com IA"}
          </button>
        )}
      </div>
      {s && open && (
        <div className="mt-2 space-y-1 rounded-xl bg-fill/70 p-3 text-[13px] text-ink">
          <p>{s.resumo}</p>
          {s.objecoes && (
            <p>
              <span className="font-semibold">Objeções:</span> {s.objecoes}
            </p>
          )}
          {s.proximoPasso && (
            <p>
              <span className="font-semibold">Próximo passo:</span> {s.proximoPasso}
            </p>
          )}
        </div>
      )}
      {err && <p className="mt-1 text-danger">{err}</p>}
    </div>
  );
}

/** Mensagens seguidas da mesma pessoa (até 5 min entre uma e outra) ficam agrupadas. */
function sameRun(a: Msg, b: Msg) {
  return (
    a.direction === b.direction &&
    a.internal === b.internal &&
    a.sentByAi === b.sentByAi &&
    (a.sentByName ?? "") === (b.sentByName ?? "") &&
    Math.abs(new Date(b.sentAt).getTime() - new Date(a.sentAt).getTime()) < 5 * 60_000
  );
}

function Bubble({
  m,
  first = true,
  last = true,
  fresh = false,
  onRetry,
  onReply,
  onEdit,
  onError,
}: {
  m: Msg;
  /** Primeira e última de um grupo de mensagens seguidas da mesma pessoa. */
  first?: boolean;
  last?: boolean;
  /** Chegou agora (entra com animação). */
  fresh?: boolean;
  onRetry: () => void;
  onReply: () => void;
  onEdit: () => void;
  onError: (e: string | null) => void;
}) {
  const out = m.direction === "out";
  const [retrying, setRetrying] = useState(false);
  const [menu, setMenu] = useState(false);
  if (m.internal)
    return (
      <div className={cx("flex justify-end", last ? "mb-2" : "mb-0.5", fresh && "msg-in")} data-testid="note">
        <div className="max-w-[82%] rounded-[18px] rounded-br-md border border-warn/30 bg-warn-soft px-3 py-2 text-ink md:max-w-[65%]">
          <p className="mb-0.5 flex items-center gap-1 text-[11px] font-semibold text-warn">
            <StickyNote size={12} /> Nota interna{m.sentByName ? ` · ${m.sentByName.split(" ")[0]}` : ""}
          </p>
          <p className="whitespace-pre-wrap break-words text-[15px] leading-snug">{m.body}</p>
          <p className="mt-1 text-right text-[11px] text-ink-3">{messageTime(m.sentAt)}</p>
        </div>
      </div>
    );
  const showBody = m.body && m.type !== "location";
  const deleted = !!m.deletedAt;
  async function remove() {
    setMenu(false);
    if (!confirm("Apagar esta mensagem para todos?")) return;
    onError(null);
    try {
      await api(`/api/mensagens/${m.id}`, { method: "DELETE" });
      onRetry();
    } catch (e) {
      onError((e as Error).message);
    }
  }
  // Horário (e quem mandou) no canto da última linha do texto, como no WhatsApp.
  const inlineMeta = !!showBody && m.status !== "failed";
  const meta = (spacer: boolean) => (
    <>
      {m.automation && AUTOMATION_LABEL[m.automation] && (
        <span className="mr-1 font-semibold">{AUTOMATION_LABEL[m.automation]}</span>
      )}
      {m.editedAt && <span className="mr-1">editada</span>}
      {out && m.sentByAi && <span className="mr-1 font-semibold">IA</span>}
      {out && !m.sentByAi && m.sentByName && first && (
        <span className="mr-1 truncate">{m.sentByName.split(" ")[0]}</span>
      )}
      <span className="tabular-nums">{messageTime(m.sentAt)}</span>
      {/* Na cópia que só reserva espaço, um bloco do mesmo tamanho (sem rótulo duplicado). */}
      {out && (spacer ? <span className="inline-block w-3.5" /> : <StatusIcon s={m.status} />)}
    </>
  );
  return (
    <div
      className={cx(
        "group flex items-center gap-1",
        out ? "justify-end" : "justify-start",
        last ? "mb-2" : "mb-0.5",
        fresh && "msg-in",
      )}
      data-testid="message"
    >
      {out && !deleted && (
        <MessageMenu
          open={menu}
          setOpen={setMenu}
          m={m}
          onReply={onReply}
          onEdit={onEdit}
          onDelete={remove}
        />
      )}
      <div
        className={cx(
          "relative max-w-[82%] rounded-[18px] px-3 py-1.5 md:max-w-[65%]",
          // A pontinha fica só na primeira do grupo.
          first && (out ? "rounded-tr-[6px]" : "rounded-tl-[6px]"),
          out
            ? "bg-accent text-white"
            : "bg-surface text-ink shadow-[0_1px_1px_rgba(0,0,0,0.06)] dark:shadow-none",
          m.status === "failed" && "bg-danger-soft text-danger",
          deleted && "opacity-70",
        )}
      >
        {m.quoted && (
          <div
            className={cx(
              "mb-1.5 rounded-lg border-l-4 px-2 py-1 text-[13px]",
              out ? "border-white/60 bg-white/15" : "border-accent bg-surface",
            )}
            data-testid="citacao"
          >
            <p className="font-semibold">{m.quoted.fromMe ? "Você" : "Cliente"}</p>
            <p className="line-clamp-2 opacity-90">{snippet(m.quoted)}</p>
          </div>
        )}
        {deleted && (
          <p className="mb-1 text-[13px] italic" data-testid="apagada">
            {out ? "Você apagou esta mensagem" : "O cliente apagou esta mensagem"}
          </p>
        )}
        {m.type !== "text" && !deleted && <Media m={m} out={out} />}
        {showBody && (
          <p
            className={cx(
              "whitespace-pre-wrap break-words text-[15px] leading-snug",
              m.type !== "text" && "mt-1.5",
              deleted && "text-[13px] line-through",
            )}
          >
            {m.body}
            {inlineMeta && (
              // Reserva o espaço do horário no fim da última linha (o horário de verdade fica por cima).
              <span aria-hidden className="invisible ml-2 inline-flex items-center gap-1 text-[11px]">
                {meta(true)}
              </span>
            )}
          </p>
        )}
        {m.type === "other" && !m.body && <p className="text-[14px] opacity-80">Mensagem não suportada</p>}
        <div
          className={cx(
            "flex items-center justify-end gap-1 text-[11px] leading-none",
            inlineMeta ? "absolute right-3 bottom-[7px]" : "mt-1",
            out ? "text-white/75" : "text-ink-3",
          )}
        >
          {meta(false)}
        </div>
        {m.status === "failed" && (
          <button
            type="button"
            disabled={retrying}
            onClick={async () => {
              setRetrying(true);
              await fetch(`/api/mensagens/${m.id}/reenviar`, { method: "POST" }).catch(() => {});
              setRetrying(false);
              onRetry();
            }}
            className="mt-1 text-[13px] font-semibold underline"
          >
            Não enviada. Tentar de novo
          </button>
        )}
      </div>
      {!out && !deleted && (
        <MessageMenu
          open={menu}
          setOpen={setMenu}
          m={m}
          onReply={onReply}
          onEdit={onEdit}
          onDelete={remove}
        />
      )}
    </div>
  );
}

function MessageMenu({
  open,
  setOpen,
  m,
  onReply,
  onEdit,
  onDelete,
}: {
  open: boolean;
  setOpen: (v: boolean) => void;
  m: Msg;
  onReply: () => void;
  onEdit: () => void;
  onDelete: () => void;
}) {
  const canReply = m.status !== "failed" && m.status !== "pending";
  if (!canReply && !m.canEdit && !m.canDelete) return null;
  return (
    <div className="relative shrink-0">
      <button
        type="button"
        onClick={() => setOpen(!open)}
        aria-label="Ações da mensagem"
        className="rounded-full p-1 text-ink-3 opacity-60 hover:bg-fill hover:opacity-100 md:opacity-0 md:group-hover:opacity-100"
      >
        <MoreHorizontal size={16} />
      </button>
      {open && (
        <div
          className={cx(
            "absolute top-7 z-20 w-44 rounded-xl bg-surface p-1 text-[14px] shadow-lg ring-1 ring-separator",
            m.direction === "out" ? "right-0" : "left-0",
          )}
        >
          {canReply && (
            <button
              type="button"
              className="block w-full rounded-lg px-3 py-2 text-left hover:bg-fill"
              onClick={() => {
                setOpen(false);
                onReply();
              }}
            >
              Responder
            </button>
          )}
          {m.canEdit && (
            <button
              type="button"
              className="block w-full rounded-lg px-3 py-2 text-left hover:bg-fill"
              onClick={() => {
                setOpen(false);
                onEdit();
              }}
            >
              Editar
            </button>
          )}
          {m.canDelete && (
            <button
              type="button"
              className="block w-full rounded-lg px-3 py-2 text-left text-danger hover:bg-fill"
              onClick={onDelete}
            >
              Apagar para todos
            </button>
          )}
        </div>
      )}
    </div>
  );
}

const whenFmt = new Intl.DateTimeFormat("pt-BR", {
  timeZone: "America/Sao_Paulo",
  day: "2-digit",
  month: "2-digit",
  hour: "2-digit",
  minute: "2-digit",
});

function Composer({
  id,
  contactName,
  onSent,
  replyTo,
  editing,
  onCancel,
  scheduled,
  runs,
}: {
  id: string;
  contactName: string;
  onSent: () => void;
  replyTo: Msg | null;
  editing: Msg | null;
  onCancel: () => void;
  scheduled: Scheduled[];
  runs: FlowRun[];
}) {
  const { quickReplies, flows = [] } = useContext(Extras);
  const [flowMenu, setFlowMenu] = useState(false);
  async function startFlow(flowId: string) {
    setFlowMenu(false);
    setError(null);
    try {
      await api(`/api/fluxos/${flowId}/iniciar`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ conversationId: id }),
      });
      onSent();
    } catch (e) {
      setError((e as Error).message);
    }
  }
  const [text, setText] = useState("");
  const [scheduleAt, setScheduleAt] = useState<string | null>(null);
  // Entrou em modo edição: traz o texto da mensagem.
  useEffect(() => {
    if (editing) {
      setText(editing.body ?? "");
      setScheduleAt(null);
      areaRef.current?.focus();
    }
  }, [editing]);
  useEffect(() => {
    if (replyTo) areaRef.current?.focus();
  }, [replyTo]);
  const [file, setFile] = useState<File | null>(null);
  const [note, setNote] = useState(false);
  const [more, setMore] = useState(false);
  const [editingSched, setEditingSched] = useState<Scheduled | null>(null);
  const voice = useVoiceRecorder();
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pick, setPick] = useState(0);
  const fileRef = useRef<HTMLInputElement>(null);
  const areaRef = useRef<HTMLTextAreaElement>(null);

  // Atalho "/": lista as respostas rápidas enquanto a pessoa digita o atalho.
  const slash = !note && /^\/[\w-]*$/.test(text) ? text.slice(1).toLowerCase() : null;
  const matches =
    slash === null
      ? []
      : quickReplies
          .filter((r) => r.shortcut.includes(slash))
          .sort((a, b) => Number(!a.shortcut.startsWith(slash)) - Number(!b.shortcut.startsWith(slash)))
          .slice(0, 6);

  function choose(r: QuickReply) {
    setText(fillReply(r.body, contactName));
    setPick(0);
    areaRef.current?.focus();
  }

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    if (sending || (!text.trim() && !file)) return;
    setSending(true);
    setError(null);
    const json = (body: unknown) => ({
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    try {
      if (editing) {
        await api(`/api/mensagens/${editing.id}/editar`, json({ text }));
        onCancel();
      } else if (note) {
        await api(`/api/conversas/${id}/notas`, json({ text }));
      } else if (scheduleAt !== null) {
        if (!scheduleAt) throw new Error("Escolha dia e hora para agendar.");
        if (editingSched)
          await api(`/api/agendadas/${editingSched.id}`, {
            ...json({ text, sendAt: scheduleAt }),
            method: "PATCH",
          });
        else await api(`/api/conversas/${id}/agendar`, json({ text, sendAt: scheduleAt }));
        setScheduleAt(null);
        setEditingSched(null);
      } else {
        const fd = new FormData();
        if (text.trim()) fd.set("text", text);
        if (file) fd.set("file", file);
        if (replyTo) fd.set("replyTo", replyTo.id);
        await api(`/api/conversas/${id}/mensagens`, { method: "POST", body: fd });
        if (replyTo) onCancel();
      }
      setText("");
      setFile(null);
      if (fileRef.current) fileRef.current.value = "";
      onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
      areaRef.current?.focus();
    }
  }

  async function sendVoice() {
    const f = await voice.stop();
    if (!f) return;
    setSending(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.set("file", f);
      if (replyTo) fd.set("replyTo", replyTo.id);
      await api(`/api/conversas/${id}/mensagens`, { method: "POST", body: fd });
      if (replyTo) onCancel();
      onSent();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }
  const startSchedule = () => {
    setNote(false);
    setEditingSched(null);
    setScheduleAt((v) => (v === null ? "" : null));
  };
  const toggleNote = () => {
    setNote((v) => !v);
    setScheduleAt(null);
    setEditingSched(null);
  };
  const showMic = !text.trim() && !file && !note && !editing && scheduleAt === null;

  return (
    <form
      onSubmit={submit}
      className={cx(
        "material kb-tight relative border-t border-separator px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-2.5 md:px-5",
        note && "bg-warn-soft/60",
      )}
    >
      {error && (
        <div className="mb-2">
          <Notice>{error}</Notice>
        </div>
      )}
      {matches.length > 0 && (
        <ul
          aria-label="Respostas rápidas"
          className="absolute right-3 bottom-full left-3 mb-2 max-h-72 overflow-y-auto rounded-2xl bg-surface p-1 shadow-lg ring-1 ring-separator md:right-5 md:left-5"
        >
          {matches.map((r, i) => (
            <li key={r.id}>
              <button
                type="button"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => choose(r)}
                className={cx(
                  "block w-full rounded-xl px-3 py-2 text-left",
                  i === pick ? "bg-fill" : "hover:bg-fill/60",
                )}
              >
                <span className="block text-[13px] font-semibold text-accent">/{r.shortcut}</span>
                <span className="line-clamp-2 block text-[14px] text-ink-2">{r.body}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {scheduled.length > 0 && !editing && (
        <ul className="mb-2 space-y-1" data-testid="agendadas">
          {scheduled.map((sm) => (
            <li key={sm.id} className="flex items-center gap-2 rounded-xl bg-fill px-3 py-1.5 text-[13px]">
              <Clock size={14} className="shrink-0 text-ink-2" />
              <span className="shrink-0 font-medium">{whenFmt.format(new Date(sm.sendAt))}</span>
              <span className="min-w-0 flex-1 truncate text-ink-2">{sm.body}</span>
              <button
                type="button"
                className="shrink-0 font-semibold text-accent"
                onClick={() => {
                  setNote(false);
                  setEditingSched(sm);
                  setText(sm.body);
                  setScheduleAt(toBrInput(sm.sendAt));
                  areaRef.current?.focus();
                }}
              >
                Editar
              </button>
              <button
                type="button"
                className="shrink-0 font-semibold text-danger"
                onClick={async () => {
                  await api(`/api/agendadas/${sm.id}`, { method: "DELETE" }).catch(() => {});
                  onSent();
                }}
              >
                Cancelar
              </button>
            </li>
          ))}
        </ul>
      )}
      {runs.length > 0 && !editing && (
        <ul className="mb-2 space-y-1" data-testid="fluxos-ativos">
          {runs.map((r) => (
            <li
              key={r.id}
              className="flex items-center gap-2 rounded-xl bg-accent-soft px-3 py-1.5 text-[13px] text-accent"
            >
              <Workflow size={14} className="shrink-0" />
              <span className="shrink-0 font-semibold">{r.flowName}</span>
              <span className="min-w-0 flex-1 truncate">
                passo {r.stepIndex + 1} de {r.totalSteps} · {r.next} · {whenFmt.format(new Date(r.nextAt))}
              </span>
              <button
                type="button"
                className="shrink-0 font-semibold text-danger"
                onClick={async () => {
                  await api(`/api/fluxos/execucoes/${r.id}/parar`, { method: "POST" }).catch(() => {});
                  onSent();
                }}
              >
                Parar
              </button>
            </li>
          ))}
        </ul>
      )}
      {flowMenu && flows.length > 0 && (
        <ul
          aria-label="Fluxos disponíveis"
          className="absolute right-3 bottom-full left-3 mb-2 max-h-72 overflow-y-auto rounded-2xl bg-surface p-1 shadow-lg ring-1 ring-separator md:right-auto md:left-5 md:w-80"
        >
          <li className="px-3 py-1.5 text-[12px] font-medium text-ink-3">Enviar fluxo para este cliente</li>
          {flows.map((f) => (
            <li key={f.id}>
              <button
                type="button"
                disabled={f.active === false}
                onClick={() => startFlow(f.id)}
                className="block w-full rounded-xl px-3 py-2 text-left text-[14px] hover:bg-fill disabled:opacity-50 disabled:hover:bg-transparent"
              >
                {f.name}
                {f.active === false && (
                  <span className="block text-[12px] text-ink-3">Desligado: ligue em Fluxos para usar</span>
                )}
              </button>
            </li>
          ))}
        </ul>
      )}
      {(replyTo || editing) && (
        <div className="mb-2 flex items-center gap-2 rounded-xl border-l-4 border-accent bg-fill px-3 py-1.5 text-[13px]">
          <span className="min-w-0 flex-1 truncate">
            <span className="font-semibold">{editing ? "Editando: " : "Respondendo: "}</span>
            {snippet((editing ?? replyTo) as Msg)}
          </span>
          <button
            type="button"
            onClick={() => {
              if (editing) setText("");
              onCancel();
            }}
            aria-label="Cancelar"
            className="text-ink-2"
          >
            <X size={16} />
          </button>
        </div>
      )}
      {scheduleAt !== null && !editing && (
        <div className="mb-2 flex flex-wrap items-center gap-2 rounded-xl bg-accent-soft px-3 py-1.5 text-[13px] text-accent">
          <Clock size={14} />
          <span className="font-medium">{editingSched ? "Editando, sai em" : "Agendar para"}</span>
          <input
            type="datetime-local"
            value={scheduleAt}
            onChange={(e) => setScheduleAt(e.target.value)}
            aria-label="Agendar para"
            className="rounded-lg bg-surface px-2 py-1 text-ink"
          />
          <button
            type="button"
            onClick={() => {
              setScheduleAt(null);
              if (editingSched) {
                setEditingSched(null);
                setText("");
              }
            }}
            className="ml-auto font-semibold"
          >
            Cancelar
          </button>
          <span className="w-full text-[12px] text-accent/80">
            Dica: #periodo-dia vira bom dia, boa tarde ou boa noite na hora do envio.
          </span>
        </div>
      )}
      {note && (
        <p className="mb-1.5 flex items-center gap-1 text-[12px] font-medium text-warn">
          <StickyNote size={12} /> Nota interna: só a equipe vê, não vai para o cliente.
          <button type="button" onClick={toggleNote} className="ml-auto font-semibold">
            Sair
          </button>
        </p>
      )}
      {file && !note && (
        <div className="mb-2 flex items-center gap-2 rounded-xl bg-fill px-3 py-2 text-[14px]">
          <Paperclip size={16} className="text-ink-2" />
          <span className="min-w-0 flex-1 truncate">{file.name}</span>
          <button
            type="button"
            onClick={() => {
              setFile(null);
              if (fileRef.current) fileRef.current.value = "";
            }}
            aria-label="Remover anexo"
            className="text-ink-2"
          >
            <X size={16} />
          </button>
        </div>
      )}
      <input
        ref={fileRef}
        type="file"
        className="hidden"
        data-testid="file-input"
        onChange={(e) => setFile(e.target.files?.[0] ?? null)}
      />
      {voice.error && (
        <div className="mb-2">
          <Notice>{voice.error}</Notice>
        </div>
      )}
      {more && (
        <ul
          aria-label="Mais opções"
          className="absolute right-3 bottom-full left-3 mb-2 overflow-hidden rounded-2xl bg-surface p-1 shadow-lg ring-1 ring-separator md:hidden"
        >
          {[
            { label: "Foto, vídeo ou arquivo", icon: Paperclip, run: () => fileRef.current?.click() },
            { label: "Agendar mensagem", icon: Clock, run: startSchedule },
            { label: "Nota interna", icon: StickyNote, run: toggleNote },
            ...(flows.length
              ? [{ label: "Enviar fluxo", icon: Workflow, run: () => setFlowMenu(true) }]
              : []),
            ...(quickReplies.length
              ? [
                  {
                    label: "Respostas rápidas",
                    icon: Zap,
                    run: () => {
                      setText("/");
                      areaRef.current?.focus();
                    },
                  },
                ]
              : []),
          ].map((o) => (
            <li key={o.label}>
              <button
                type="button"
                onClick={() => {
                  setMore(false);
                  o.run();
                }}
                className="flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left text-[16px] hover:bg-fill"
              >
                <o.icon size={20} className="text-accent" /> {o.label}
              </button>
            </li>
          ))}
        </ul>
      )}
      {voice.recording ? (
        <div className="flex items-center gap-2" data-testid="gravando">
          <button
            type="button"
            onClick={voice.cancel}
            aria-label="Descartar áudio"
            className="rounded-full p-2.5 text-danger hover:bg-danger-soft"
          >
            <Trash2 size={22} />
          </button>
          <div className="flex h-11 flex-1 items-center gap-2 rounded-full bg-fill px-4 text-[15px]">
            <span className="size-2.5 animate-pulse rounded-full bg-danger" />
            <span className="tabular-nums">{mmss(voice.seconds)}</span>
            <span className="truncate text-ink-3">Gravando áudio…</span>
          </div>
          <button
            type="button"
            onClick={sendVoice}
            aria-label="Enviar áudio"
            className="flex h-11 w-11 items-center justify-center rounded-full bg-accent text-white"
          >
            <SendHorizontal size={20} />
          </button>
        </div>
      ) : (
        <div className="flex items-end gap-1.5">
          {!editing && (
            <button
              type="button"
              onClick={() => setMore((v) => !v)}
              aria-label="Mais opções"
              aria-expanded={more}
              className={cx(
                "mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full md:hidden",
                more ? "bg-accent-soft text-accent" : "text-ink-2 hover:bg-fill",
              )}
            >
              <Plus size={24} />
            </button>
          )}
          <div className="hidden items-end gap-1.5 md:flex">
            {!note && !editing && scheduleAt === null && (
              <button
                type="button"
                onClick={() => fileRef.current?.click()}
                className="mb-1 rounded-full p-2 text-ink-2 hover:bg-fill"
                aria-label="Anexar arquivo"
              >
                <Paperclip size={20} />
              </button>
            )}
            {!editing && !note && !file && (
              <button
                type="button"
                onClick={startSchedule}
                aria-pressed={scheduleAt !== null}
                aria-label="Agendar mensagem"
                title="Agendar mensagem"
                className={cx(
                  "mb-1 rounded-full p-2 hover:bg-fill",
                  scheduleAt !== null ? "bg-accent-soft text-accent" : "text-ink-2",
                )}
              >
                <Clock size={20} />
              </button>
            )}
            {!editing && (
              <button
                type="button"
                onClick={toggleNote}
                aria-pressed={note}
                aria-label="Nota interna"
                title="Nota interna"
                className={cx(
                  "mb-1 rounded-full p-2 hover:bg-fill",
                  note ? "bg-warn-soft text-warn" : "text-ink-2",
                )}
              >
                <StickyNote size={20} />
              </button>
            )}
            {!note && !editing && flows.length > 0 && (
              <button
                type="button"
                onClick={() => setFlowMenu((v) => !v)}
                aria-label="Enviar fluxo"
                title="Enviar fluxo"
                className={cx(
                  "mb-1 rounded-full p-2 hover:bg-fill",
                  flowMenu ? "bg-accent-soft text-accent" : "text-ink-2",
                )}
              >
                <Workflow size={20} />
              </button>
            )}
            {!note && !editing && quickReplies.length > 0 && (
              <button
                type="button"
                onClick={() => {
                  setText("/");
                  areaRef.current?.focus();
                }}
                aria-label="Respostas rápidas"
                title="Respostas rápidas (/)"
                className="mb-1 rounded-full p-2 text-ink-2 hover:bg-fill"
              >
                <Zap size={20} />
              </button>
            )}
          </div>
          <textarea
            ref={areaRef}
            value={text}
            onChange={(e) => {
              setText(e.target.value);
              setPick(0);
            }}
            onKeyDown={(e) => {
              if (matches.length) {
                if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                  e.preventDefault();
                  setPick((p) => (p + (e.key === "ArrowDown" ? 1 : matches.length - 1)) % matches.length);
                  return;
                }
                if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey) {
                  e.preventDefault();
                  const r = matches[pick];
                  if (r) choose(r);
                  return;
                }
                if (e.key === "Escape") {
                  setText("");
                  return;
                }
              }
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
            rows={1}
            placeholder={note ? "Nota para a equipe" : file ? "Legenda (opcional)" : "Mensagem (/ atalhos)"}
            aria-label={note ? "Nota interna" : "Mensagem"}
            className={cx(
              "max-h-40 min-h-10 flex-1 resize-none rounded-[20px] border bg-surface px-4 py-2 text-[15px] outline-none",
              note ? "border-warn/40 focus:border-warn" : "border-separator focus:border-accent",
            )}
            style={{ fieldSizing: "content" } as React.CSSProperties}
          />
          {showMic ? (
            <button
              type="button"
              onClick={() => voice.start()}
              disabled={sending}
              className="pop-in mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-accent text-white transition-transform active:scale-95 disabled:opacity-30"
              aria-label="Gravar áudio"
              title="Gravar áudio (vai como mensagem de voz)"
            >
              <Mic size={20} />
            </button>
          ) : (
            <button
              type="submit"
              disabled={sending || (!text.trim() && !file)}
              className={cx(
                "pop-in mb-0.5 flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-white transition-[transform,opacity] active:scale-95 disabled:opacity-30",
                note ? "bg-warn" : "bg-accent",
              )}
              aria-label={
                note
                  ? "Salvar nota"
                  : editing
                    ? "Salvar edição"
                    : scheduleAt !== null
                      ? editingSched
                        ? "Salvar agendamento"
                        : "Agendar"
                      : "Enviar"
              }
            >
              {note ? (
                <StickyNote size={16} />
              ) : scheduleAt !== null ? (
                <Clock size={16} />
              ) : editing ? (
                <Check size={16} />
              ) : (
                <SendHorizontal size={18} />
              )}
            </button>
          )}
        </div>
      )}
    </form>
  );
}

function NewConversation({
  connections,
  onClose,
  onStarted,
}: {
  connections: Connection[];
  onClose: () => void;
  onStarted: (id: string) => void;
}) {
  const usable = connections.filter((c) => c.status === "open");
  const [connectionId, setConnectionId] = useState(usable[0]?.id ?? "");
  const [phone, setPhone] = useState("");
  const [brazil, setBrazil] = useState(true);
  const [landline, setLandline] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>("/api/conversas/nova", {
        method: "POST",
        body: JSON.stringify({ connectionId, phone, brazil, landline }),
      });
      onStarted(r.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Nova conversa"
    >
      <form
        onSubmit={submit}
        className="w-full max-w-[420px] space-y-4 rounded-t-[22px] bg-surface p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-float md:rounded-[22px]"
      >
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[20px] font-semibold">Nova conversa</h2>
            <p className="mt-1 text-[14px] text-ink-2">Digite o número com DDD.</p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-fill p-2 text-ink-2 md:p-1.5"
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
        </div>
        {usable.length === 0 ? (
          <Notice>Nenhuma conexão de WhatsApp conectada agora.</Notice>
        ) : (
          <>
            {usable.length > 1 && (
              <Field label="Enviar por">
                <Select value={connectionId} onChange={(e) => setConnectionId(e.target.value)}>
                  {usable.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.name} {c.phone ? `· ${formatPhone(c.phone)}` : ""}
                    </option>
                  ))}
                </Select>
              </Field>
            )}
            <Field
              label="Número"
              hint={brazil ? "O +55 e o 9 do celular entram sozinhos se faltarem." : undefined}
            >
              <Input
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                inputMode="tel"
                placeholder="(48) 99999-9999"
                required
                autoFocus
              />
            </Field>
            <label className="flex items-center justify-between text-[15px]">
              Número brasileiro
              <input
                type="checkbox"
                checked={brazil}
                onChange={(e) => setBrazil(e.target.checked)}
                className="h-5 w-5 accent-[var(--accent)]"
              />
            </label>
            {brazil && (
              <label className="flex items-center justify-between text-[15px]">
                Telefone fixo (não colocar o 9)
                <input
                  type="checkbox"
                  checked={landline}
                  onChange={(e) => setLandline(e.target.checked)}
                  className="h-5 w-5 accent-[var(--accent)]"
                />
              </label>
            )}
            {error && <Notice>{error}</Notice>}
            <Button size="lg" disabled={busy || !phone.trim()}>
              {busy ? "Conferindo número…" : "Iniciar conversa"}
            </Button>
          </>
        )}
      </form>
    </div>
  );
}
