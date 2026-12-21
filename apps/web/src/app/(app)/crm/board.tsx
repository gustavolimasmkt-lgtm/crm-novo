"use client";

import {
  Calculator,
  Car,
  Check,
  CheckSquare,
  KanbanSquare,
  List,
  ListTodo,
  MessageCircle,
  Plus,
  Search,
  Send,
  Settings2,
  ThumbsDown,
  ThumbsUp,
  Trash2,
  Upload,
  X,
} from "lucide-react";
import Link from "next/link";
import { type FormEvent, useCallback, useEffect, useRef, useState } from "react";
import { type Qualification, QualifyButtons, type QualifyMeta } from "@/components/qualify";
import { Avatar, Badge, Button, cx, Field, Input, Notice, Select } from "@/components/ui";
import { formatPhone } from "@/lib/format";
import { subscribeLive } from "@/lib/live";
import { FollowUpBadge, LostReasonDialog, LostReasonLine, LostReasonPicker, todaySP } from "./deal-extras";
import { BulkBar, DealList } from "./deal-list";
import { DealSchedule } from "./deal-schedule";

type Deal = {
  id: string;
  number: number;
  title: string;
  valueCents: number | null;
  stageId: string;
  contactId: string;
  contactPhone: string | null;
  assignedUserId: string | null;
  assignedUserName: string | null;
  updatedAt: string;
  createdAt: string;
  interest: string | null;
  followUpOn: string | null;
  followUpDaily: boolean;
  lostReason: string | null;
  qualification: Qualification;
  tagIds: string[];
};
type Stage = {
  id: string;
  name: string;
  color: string;
  kind: "open" | "scheduled" | "won" | "lost";
  count: number;
  /** Ganho e Perdido: quantas ficaram só na Lista (o quadro traz as mais recentes). */
  hidden?: number;
  totalCents: number | null;
  deals: Deal[];
};
type BoardData = {
  pipelines: { id: string; name: string; isDefault: boolean }[];
  pipeline: { id: string; name: string };
  stages: Stage[];
  showValues: boolean;
};
type Person = { id: string; name: string };
type Tag = { id: string; name: string; color: string; kind?: "organize" | "dispatch" };

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const money = (c: number | null | undefined) => brl.format((c ?? 0) / 100);
const centsToInput = (c: number | null | undefined) =>
  ((c ?? 0) / 100).toLocaleString("pt-BR", { minimumFractionDigits: 2, maximumFractionDigits: 2 });

async function api<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, {
    method: body === undefined ? "GET" : "POST",
    cache: "no-store",
    ...(body === undefined ? {} : { body: body instanceof FormData ? body : JSON.stringify(body) }),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Erro inesperado.");
  return j as T;
}

/**
 * Renderizações do servidor já mostradas nesta aba. A primeira vez os dados acabaram de chegar e o
 * quadro não busca de novo; voltar para a página reaproveita a mesma renderização (dados velhos): aí busca.
 */
const seenRenders = new Set<string>();

function daysSince(iso: string) {
  const d = Math.floor((Date.now() - new Date(iso).getTime()) / 86_400_000);
  return d <= 0 ? "hoje" : d === 1 ? "1 dia" : `${d} dias`;
}

export function Board({
  initial,
  initialOpen,
  people,
  sources,
  tags,
  me,
  canReassign,
  canDelete,
  canSettings,
  canExport,
  initialView,
  initialTagId = "",
  renderId,
}: {
  initial: BoardData;
  initialOpen: string | null;
  people: Person[];
  sources: { id: string; name: string }[];
  tags: Tag[];
  me: string;
  canReassign: boolean;
  canDelete: boolean;
  canSettings: boolean;
  canExport: boolean;
  initialView: "quadro" | "lista";
  initialTagId?: string;
  renderId: string;
}) {
  const [board, setBoard] = useState(initial);
  const [pipelineId, setPipelineId] = useState(initial.pipeline.id);
  const [q, setQ] = useState("");
  const [owner, setOwner] = useState("");
  const [tagId, setTagId] = useState(initialTagId);
  const [followUp, setFollowUp] = useState("");
  const [qualification, setQualification] = useState("");
  // Seleção em massa no quadro: toca nas fichas (ou marca a coluna) e aplica uma ação.
  const [selecting, setSelecting] = useState(false);
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [bulkNotice, setBulkNotice] = useState<string | null>(null);
  const togglePick = (ids: string[], on?: boolean) =>
    setPicked((cur) => {
      const n = new Set(cur);
      const add = on ?? !ids.every((i) => n.has(i));
      for (const i of ids) {
        if (add) n.add(i);
        else n.delete(i);
      }
      return n;
    });
  const stopSelecting = () => {
    setSelecting(false);
    setPicked(new Set());
  };
  async function applyBulk(action: Record<string, unknown>, label: string) {
    setBulkNotice(null);
    setError(null);
    try {
      const r = await fetch("/api/crm/lista/acoes", {
        method: "POST",
        body: JSON.stringify({ ids: [...picked], action }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Falhou.");
      setBulkNotice(
        `${label}: ${j.done} de ${j.total}${j.failed ? ` (${j.failed} não deu: ${j.error ?? "sem permissão"})` : ""}.`,
      );
      setPicked(new Set());
      load();
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    }
  }
  // Arrastou para uma etapa de perda: pergunta o motivo antes de mover.
  const [askLost, setAskLost] = useState<{ dealId: string; stageId: string; title: string } | null>(null);
  const [open, setOpen] = useState<string | null>(initialOpen);
  const [view, setView] = useState(initialView);
  const viewRef = useRef(initialView);
  viewRef.current = view;
  // "Ver na Lista" de uma coluna de Ganho/Perdido: abre a Lista já filtrada nessa etapa.
  const [listStage, setListStage] = useState("");
  // Trocou para a Lista: sai da seleção do quadro. Esc também sai.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reage só à troca de visão
  useEffect(() => {
    if (view !== "quadro") stopSelecting();
  }, [view]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: stopSelecting só limpa estado
  useEffect(() => {
    if (!selecting) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) stopSelecting();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [selecting]);
  const [tick, setTick] = useState(0);
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const dragging = useRef<string | null>(null);
  // Celular: qual etapa está na tela (o quadro desliza de uma em uma).
  const boardRef = useRef<HTMLDivElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const [activeStage, setActiveStage] = useState(0);
  const stageStep = () => {
    const el = boardRef.current;
    const first = el?.firstElementChild as HTMLElement | null;
    return first ? first.offsetWidth + 12 : 1;
  };
  function onBoardScroll() {
    const el = boardRef.current;
    if (!el) return;
    const i = Math.round(el.scrollLeft / stageStep());
    if (i === activeStage) return;
    setActiveStage(i);
    // Rola só a faixa de etapas (scrollIntoView levaria a página junto).
    const chips = chipsRef.current;
    const chip = chips?.children[i] as HTMLElement | undefined;
    if (chips && chip) chips.scrollTo({ left: chip.offsetLeft - 16, behavior: "smooth" });
  }
  function goToStage(i: number) {
    boardRef.current?.scrollTo({ left: i * stageStep(), behavior: "smooth" });
  }
  const [over, setOver] = useState<string | null>(null);

  const boardReq = useRef(0);
  const load = useCallback(async () => {
    const p = new URLSearchParams({ funil: pipelineId });
    if (q.trim()) p.set("q", q.trim());
    if (owner) p.set("responsavel", owner);
    if (tagId) p.set("etiqueta", tagId);
    if (followUp) p.set("followup", followUp);
    if (qualification) p.set("qualificacao", qualification);
    try {
      const reqId = ++boardReq.current;
      const b = await api<BoardData>(`/api/crm/board?${p}`);
      if (reqId === boardReq.current) setBoard(b);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [pipelineId, q, owner, tagId, followUp, qualification]);

  const firstLoad = useRef(true);
  useEffect(() => {
    if (firstLoad.current) {
      firstLoad.current = false;
      if (!seenRenders.has(renderId)) {
        seenRenders.add(renderId);
        return;
      }
    }
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q, renderId]);

  useEffect(() => {
    const url = new URL(window.location.href);
    url.searchParams.set("funil", pipelineId);
    if (open) url.searchParams.set("n", open);
    else url.searchParams.delete("n");
    if (view === "lista") url.searchParams.set("ver", "lista");
    else url.searchParams.delete("ver");
    window.history.replaceState(null, "", url);
  }, [pipelineId, open, view]);

  useEffect(() => {
    let t: ReturnType<typeof setTimeout> | null = null;
    const off = subscribeLive((ev) => {
      if (ev.t === "connection_down") return;
      // Lead novo aparece na hora; outras mensagens não mudam o quadro (a Lista mostra "parada há").
      if (ev.t === "inbound" && !ev.lead) return;
      if (ev.t === "message" && viewRef.current === "quadro") return;
      if (t) clearTimeout(t);
      t = setTimeout(() => {
        load();
        setTick((n) => n + 1);
      }, 400);
    });
    return () => {
      off();
      if (t) clearTimeout(t);
    };
  }, [load]);

  async function move(dealId: string, stageId: string, lostReason?: string | null) {
    const from = board.stages.find((s) => s.deals.some((d) => d.id === dealId));
    if (!from || from.id === stageId) return;
    // Otimista: move na tela e confirma no servidor.
    setBoard((b) => {
      const deal = from.deals.find((d) => d.id === dealId);
      if (!deal) return b;
      return {
        ...b,
        stages: b.stages.map((s) => {
          if (s.id === from.id)
            return {
              ...s,
              count: s.count - 1,
              totalCents: s.totalCents === null ? null : s.totalCents - (deal.valueCents ?? 0),
              deals: s.deals.filter((d) => d.id !== dealId),
            };
          if (s.id === stageId)
            return {
              ...s,
              count: s.count + 1,
              totalCents: s.totalCents === null ? null : s.totalCents + (deal.valueCents ?? 0),
              deals: [{ ...deal, stageId }, ...s.deals],
            };
          return s;
        }),
      };
    });
    try {
      await api(`/api/crm/negociacoes/${dealId}`, {
        action: "move",
        stageId,
        ...(lostReason !== undefined ? { lostReason } : {}),
      });
    } catch (e) {
      setError((e as Error).message);
    }
    load();
  }

  const tagById = Object.fromEntries(tags.map((t) => [t.id, t]));

  return (
    <div className="md:-mx-4 md:-mt-4">
      <header className="mb-3 flex items-center gap-2 md:mb-4">
        <h1 className="large-title mr-1 md:mr-2">CRM</h1>
        <div
          className="flex rounded-full bg-fill p-0.5 text-[13px] font-medium"
          role="tablist"
          aria-label="Visão"
        >
          {(["quadro", "lista"] as const).map((v) => (
            <button
              key={v}
              type="button"
              role="tab"
              aria-selected={view === v}
              aria-label={v === "quadro" ? "Quadro" : "Lista"}
              title={v === "quadro" ? "Quadro" : "Lista"}
              onClick={() => {
                setListStage("");
                setView(v);
              }}
              className={cx(
                "flex items-center rounded-full px-2.5 py-1.5 md:px-3 md:py-1",
                view === v ? "bg-surface shadow-sm" : "text-ink-2",
              )}
            >
              {/* No celular só o ícone (cabe tudo numa linha). */}
              {v === "quadro" ? (
                <KanbanSquare size={16} className="md:hidden" />
              ) : (
                <List size={16} className="md:hidden" />
              )}
              <span className="hidden md:inline">{v === "quadro" ? "Quadro" : "Lista"}</span>
            </button>
          ))}
        </div>
        {/* No celular só os ícones; o nome continua no leitor de tela. */}
        <div className="ml-auto flex items-center gap-1.5 md:gap-2">
          {canSettings && (
            <>
              <Button
                size="sm"
                variant="secondary"
                onClick={() => setImporting(true)}
                aria-label="Importar"
                title="Importar"
                className="w-9 px-0 md:w-auto md:px-3"
              >
                <Upload size={15} /> <span className="hidden md:inline">Importar</span>
              </Button>
              <Link
                href="/crm/configuracoes"
                aria-label="Configurar"
                title="Configurar"
                className="inline-flex h-9 w-9 items-center justify-center gap-2 rounded-full bg-fill text-[13px] font-medium hover:bg-fill-strong md:h-8 md:w-auto md:px-3"
              >
                <Settings2 size={15} /> <span className="hidden md:inline">Configurar</span>
              </Link>
            </>
          )}
          {view === "quadro" && (
            <Button
              size="sm"
              variant={selecting ? "primary" : "secondary"}
              onClick={() => (selecting ? stopSelecting() : setSelecting(true))}
              aria-label={selecting ? "Parar de selecionar" : "Selecionar várias"}
              aria-pressed={selecting}
              title={selecting ? "Parar de selecionar" : "Selecionar várias"}
              className="w-9 px-0 md:w-auto md:px-3"
            >
              <CheckSquare size={15} />{" "}
              <span className="hidden md:inline">{selecting ? "Parar de selecionar" : "Selecionar"}</span>
            </Button>
          )}
          <Button
            size="sm"
            onClick={() => setCreating(true)}
            aria-label="Nova negociação"
            title="Nova negociação"
            className="w-9 px-0 md:w-auto md:px-3"
          >
            <Plus size={17} /> <span className="hidden md:inline">Nova negociação</span>
          </Button>
        </div>
      </header>

      <div className="mb-3 space-y-2 md:mb-4 md:flex md:flex-wrap md:gap-2 md:space-y-0">
        <div className="relative md:min-w-56 md:flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar nome, telefone ou número"
            className="h-10 pl-9 md:h-9"
            aria-label="Buscar negociações"
          />
        </div>
        <div className="scrollbar-none -mx-4 flex gap-2 overflow-x-auto px-4 md:mx-0 md:overflow-visible md:px-0">
          {board.pipelines.length > 1 && (
            <Select
              aria-label="Funil"
              value={pipelineId}
              onChange={(e) => setPipelineId(e.target.value)}
              className="h-9 w-auto max-w-[70vw] shrink-0 text-[14px] md:w-56"
            >
              {board.pipelines.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          )}
          <Select
            aria-label="Responsável"
            value={owner}
            onChange={(e) => setOwner(e.target.value)}
            className={cx("h-9 w-auto shrink-0 text-[14px] md:w-56", owner && "bg-accent-soft text-accent")}
          >
            <option value="">Todos os responsáveis</option>
            <option value="none">Sem responsável</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
          <Select
            aria-label="Follow up"
            value={followUp}
            onChange={(e) => setFollowUp(e.target.value)}
            className={cx(
              "h-9 w-auto shrink-0 text-[14px] md:w-48",
              followUp && "bg-accent-soft text-accent",
            )}
          >
            <option value="">Follow up: todos</option>
            <option value="hoje">Follow up de hoje</option>
            <option value="marcado">Com follow up</option>
          </Select>
          <Select
            aria-label="Qualificação"
            value={qualification}
            onChange={(e) => setQualification(e.target.value)}
            className={cx(
              "h-9 w-auto shrink-0 text-[14px] md:w-48",
              qualification && "bg-accent-soft text-accent",
            )}
          >
            <option value="">Qualificação: todas</option>
            <option value="qualified">Qualificados</option>
            <option value="disqualified">Desqualificados</option>
            <option value="none">Sem classificação</option>
          </Select>
          {tags.length > 0 && (
            <Select
              aria-label="Etiqueta"
              value={tagId}
              onChange={(e) => setTagId(e.target.value)}
              className={cx("h-9 w-auto shrink-0 text-[14px] md:w-56", tagId && "bg-accent-soft text-accent")}
            >
              <option value="">Etiquetas e listas</option>
              {[
                { label: "Listas de disparo", items: tags.filter((t) => t.kind === "dispatch") },
                { label: "Etiquetas", items: tags.filter((t) => t.kind !== "dispatch") },
              ]
                .filter((g) => g.items.length)
                .map((g) => (
                  <optgroup key={g.label} label={g.label}>
                    {g.items.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.name}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </Select>
          )}
        </div>
      </div>

      {error && (
        <div className="mb-3">
          <Notice>{error}</Notice>
        </div>
      )}

      {view === "quadro" && selecting && (
        <div className="mb-3 space-y-2">
          {picked.size > 0 ? (
            <BulkBar
              count={picked.size}
              canSelectAll={false}
              total={picked.size}
              onSelectAll={() => {}}
              onClear={() => setPicked(new Set())}
              stages={board.stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind }))}
              people={people}
              tags={tags}
              canReassign={canReassign}
              canDelete={canDelete}
              apply={applyBulk}
            />
          ) : (
            <p className="rounded-[var(--radius-card)] bg-accent-soft px-4 py-2.5 text-[14px] text-accent">
              Toque nas fichas para selecionar (ou marque a coluna inteira). Depois escolha a ação.
            </p>
          )}
          {bulkNotice && <Notice tone="ok">{bulkNotice}</Notice>}
        </div>
      )}

      {view === "lista" ? (
        <DealList
          pipelineId={pipelineId}
          q={q}
          owner={owner}
          tagId={tagId}
          followUp={followUp}
          qualification={qualification}
          stages={board.stages.map((s) => ({ id: s.id, name: s.name, kind: s.kind }))}
          sources={sources}
          tags={tags}
          people={people}
          canReassign={canReassign}
          canDelete={canDelete}
          canExport={canExport}
          refreshKey={tick}
          initialStage={listStage}
          onOpen={setOpen}
          onChanged={load}
        />
      ) : (
        <>
          {/* Celular: atalhos para as etapas; o quadro desliza de uma em uma. */}
          <div
            className="scrollbar-none sticky top-12 z-10 -mx-4 mb-1 flex gap-1.5 overflow-x-auto bg-bg px-4 py-1.5 md:hidden"
            ref={chipsRef}
          >
            {board.stages.map((s, i) => (
              <button
                key={s.id}
                type="button"
                onClick={() => goToStage(i)}
                aria-current={activeStage === i}
                className={cx(
                  "inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full px-3 text-[13px] font-medium",
                  activeStage === i ? "bg-ink text-bg" : "bg-fill text-ink-2",
                )}
              >
                <span className="size-2 rounded-full" style={{ background: s.color }} />
                {s.name}
                <span className={cx("tabular-nums", activeStage === i ? "opacity-70" : "text-ink-3")}>
                  {s.count}
                </span>
              </button>
            ))}
          </div>
          <div
            ref={boardRef}
            onScroll={onBoardScroll}
            className="scrollbar-none -mx-4 flex snap-x snap-mandatory items-start gap-3 overflow-x-auto scroll-px-4 px-4 pb-4 md:mx-0 md:snap-none md:items-stretch md:px-0 md:[scrollbar-width:auto]"
            data-testid="board"
          >
            {board.stages.map((s) => (
              <section
                key={s.id}
                aria-label={`Etapa ${s.name}`}
                data-testid="stage"
                onDragOver={(e) => {
                  e.preventDefault();
                  setOver(s.id);
                }}
                onDragLeave={() => setOver((o) => (o === s.id ? null : o))}
                onDrop={(e) => {
                  e.preventDefault();
                  setOver(null);
                  const id = dragging.current ?? e.dataTransfer.getData("text/plain");
                  if (!id) return;
                  const deal = board.stages.flatMap((x) => x.deals).find((x) => x.id === id);
                  if (s.kind === "lost" && deal && deal.stageId !== s.id)
                    setAskLost({ dealId: id, stageId: s.id, title: deal.title });
                  else move(id, s.id);
                }}
                className={cx(
                  "flex w-[calc(100vw-3rem)] shrink-0 snap-start flex-col rounded-[var(--radius-card)] bg-fill/60 transition-colors md:max-h-[calc(100dvh-13rem)] md:w-[280px]",
                  over === s.id && "bg-accent-soft",
                )}
              >
                <div className="flex items-center gap-2 px-3 pb-2 pt-3">
                  <span className="h-2.5 w-2.5 rounded-full" style={{ background: s.color }} />
                  <h2 className="min-w-0 flex-1 truncate text-[14px] font-semibold">{s.name}</h2>
                  {selecting && s.deals.length > 0 && (
                    <input
                      type="checkbox"
                      aria-label={`Selecionar todas de ${s.name}`}
                      title="Selecionar todas desta etapa"
                      checked={s.deals.every((d) => picked.has(d.id))}
                      onChange={(e) =>
                        togglePick(
                          s.deals.map((d) => d.id),
                          e.target.checked,
                        )
                      }
                      className="size-5 accent-[var(--accent)] md:size-4"
                    />
                  )}
                  <span className="text-[13px] text-ink-3">{s.count}</span>
                </div>
                {board.showValues && (
                  <p className="px-3 pb-2 text-[12px] text-ink-2">{money(s.totalCents)}</p>
                )}
                <div className="flex-1 space-y-2 px-2 pb-2 md:overflow-y-auto">
                  {s.deals.map((d) => (
                    <button
                      key={d.id}
                      type="button"
                      draggable={!selecting}
                      aria-pressed={selecting ? picked.has(d.id) : undefined}
                      data-testid="deal-card"
                      onDragStart={(e) => {
                        dragging.current = d.id;
                        e.dataTransfer.setData("text/plain", d.id);
                      }}
                      onDragEnd={() => {
                        dragging.current = null;
                      }}
                      onClick={() => (selecting ? togglePick([d.id]) : setOpen(d.id))}
                      className={cx(
                        "deal-card block w-full rounded-xl bg-surface p-3 text-left shadow-[0_1px_2px_rgba(0,0,0,0.06)] transition hover:shadow-md",
                        selecting && picked.has(d.id) && "ring-2 ring-accent",
                      )}
                    >
                      <div className="flex items-start justify-between gap-2">
                        {selecting && (
                          <span
                            aria-hidden
                            className={cx(
                              "mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border-2 text-[12px] font-bold text-white",
                              picked.has(d.id) ? "border-accent bg-accent" : "border-ink-3/50",
                            )}
                          >
                            {picked.has(d.id) && <Check size={14} strokeWidth={3} />}
                          </span>
                        )}
                        <p className="line-clamp-2 min-w-0 flex-1 text-[15px] font-medium leading-snug">
                          {d.title}
                        </p>
                        <span className="shrink-0 text-[11px] text-ink-3">#{d.number}</span>
                      </div>
                      {d.interest && (
                        <p
                          className="mt-1 flex items-center gap-1.5 text-[13px] font-medium text-accent"
                          data-testid="deal-interest"
                        >
                          <Car size={14} className="shrink-0" />
                          <span className="truncate">{d.interest}</span>
                        </p>
                      )}
                      {board.showValues && (d.valueCents ?? 0) > 0 && (
                        <p className="mt-1 text-[14px] font-semibold">{money(d.valueCents)}</p>
                      )}
                      {(d.followUpDaily || d.followUpOn) && (
                        <div className="mt-1.5">
                          <FollowUpBadge on={d.followUpOn} daily={d.followUpDaily} />
                        </div>
                      )}
                      {s.kind === "lost" && <LostReasonLine reason={d.lostReason} />}
                      {d.tagIds.length > 0 && (
                        <div className="mt-1.5 flex flex-wrap gap-1">
                          {d.tagIds.map((t) =>
                            tagById[t] ? (
                              tagById[t].kind === "dispatch" ? (
                                <span
                                  key={t}
                                  className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-medium"
                                  style={{ borderColor: tagById[t].color, color: tagById[t].color }}
                                  title="Lista de disparo"
                                >
                                  <Send size={10} />
                                  {tagById[t].name}
                                </span>
                              ) : (
                                <span
                                  key={t}
                                  className="rounded-full px-2 py-0.5 text-[11px] font-medium text-white"
                                  style={{ background: tagById[t].color }}
                                >
                                  {tagById[t].name}
                                </span>
                              )
                            ) : null,
                          )}
                        </div>
                      )}
                      <div className="mt-2 flex items-center gap-2 text-[12px] text-ink-3">
                        {d.assignedUserName ? <Avatar name={d.assignedUserName} size={20} /> : null}
                        <span className="min-w-0 flex-1 truncate">
                          {d.assignedUserName ?? "Sem responsável"}
                        </span>
                        {d.qualification && (
                          <span
                            className={cx(
                              "inline-flex items-center",
                              d.qualification === "qualified" ? "text-ok" : "text-danger",
                            )}
                            title={d.qualification === "qualified" ? "Qualificado" : "Desqualificado"}
                          >
                            {d.qualification === "qualified" ? (
                              <ThumbsUp size={13} />
                            ) : (
                              <ThumbsDown size={13} />
                            )}
                          </span>
                        )}
                        <span>{daysSince(d.updatedAt)}</span>
                      </div>
                    </button>
                  ))}
                  {s.deals.length === 0 && !s.hidden && (
                    <p className="px-2 py-6 text-center text-[13px] text-ink-3">Vazio</p>
                  )}
                  {(s.hidden ?? 0) > 0 && (
                    <button
                      type="button"
                      onClick={() => {
                        setListStage(s.id);
                        setView("lista");
                      }}
                      className="w-full rounded-xl px-3 py-2.5 text-center text-[13px] font-medium text-accent hover:bg-surface"
                    >
                      Mais {s.hidden} {s.hidden === 1 ? "antiga" : "antigas"} na Lista
                    </button>
                  )}
                </div>
              </section>
            ))}
          </div>
        </>
      )}

      {askLost && (
        <LostReasonDialog
          dealTitle={askLost.title}
          onCancel={() => setAskLost(null)}
          onConfirm={(reason) => {
            move(askLost.dealId, askLost.stageId, reason);
            setAskLost(null);
          }}
        />
      )}
      {open && (
        <DealPanel
          id={open}
          board={board}
          people={people}
          sources={sources}
          tags={tags}
          me={me}
          canReassign={canReassign}
          canDelete={canDelete}
          onClose={() => setOpen(null)}
          onChanged={() => {
            load();
            setTick((n) => n + 1);
          }}
        />
      )}
      {creating && (
        <NewDeal
          board={board}
          people={people}
          sources={sources}
          canReassign={canReassign}
          onClose={() => setCreating(false)}
          onCreated={(id) => {
            setCreating(false);
            load();
            setOpen(id);
          }}
        />
      )}
      {importing && <ImportDeals onClose={() => setImporting(false)} onDone={load} />}
    </div>
  );
}

/** Celular no formato da ficha do simulador: (48) 99999-9999. */
function phoneForSim(p: string | null) {
  const n = (p ?? "").replace(/\D/g, "").replace(/^55(?=\d{10,11}$)/, "");
  return n.length >= 10 ? `(${n.slice(0, 2)}) ${n.slice(2, -4)}-${n.slice(-4)}` : n;
}

/**
 * "Simular financiamento": manda nome, celular e valor para a extensão do Simulador Multibanco
 * (só no computador, com a extensão instalada). CPF, nascimento e placa ficam com o vendedor.
 */
function SimulateFinancing({
  name,
  phone,
  valueCents,
}: {
  name: string;
  phone: string | null;
  valueCents: number | null;
}) {
  const [available, setAvailable] = useState(false);
  const [sent, setSent] = useState(false);
  useEffect(() => {
    const check = () => setAvailable(!!document.documentElement.dataset.simuladorVitoria);
    check();
    const t = setTimeout(check, 1500);
    return () => clearTimeout(t);
  }, []);
  if (!available) return null;
  return (
    <button
      type="button"
      onClick={() => {
        window.postMessage(
          {
            origem: "crm-vitoria",
            tipo: "simular",
            ficha: {
              nome: name,
              celular: phoneForSim(phone),
              valor: valueCents ? Math.round(valueCents / 100).toLocaleString("pt-BR") : "",
              entrada: "",
            },
          },
          window.location.origin,
        );
        setSent(true);
        setTimeout(() => setSent(false), 2500);
      }}
      className="flex w-full items-center justify-center gap-2 rounded-[var(--radius-card)] bg-surface px-4 py-3 text-[15px] font-medium text-accent transition-colors hover:bg-fill"
      data-testid="simular-financiamento"
    >
      <Calculator size={18} />
      {sent ? "Abrindo o simulador…" : "Simular financiamento"}
    </button>
  );
}

type DealDetail = {
  id: string;
  number: number;
  title: string;
  valueCents: number | null;
  stageId: string;
  pipelineId: string;
  assignedUserId: string | null;
  sourceId: string | null;
  description: string | null;
  interest: string | null;
  followUpOn: string | null;
  followUpDaily: boolean;
  lostReason: string | null;
  stage: { kind: "open" | "scheduled" | "won" | "lost" } | null;
  extra: Record<string, string> | null;
  createdAt: string;
  contact: { id: string; name: string | null; phone: string | null; email: string | null } | null;
  tags: Tag[];
  events: {
    id: string;
    type: string;
    data: Record<string, unknown> | null;
    createdAt: string;
    actorName: string | null;
  }[];
  conversationId: string | null;
  qualification: Qualification;
  qualificationReason: string | null;
  qualifyMeta: QualifyMeta;
  adId: string | null;
  adTitle: string | null;
  adUrl: string | null;
  adApp: string | null;
  aiSummary: {
    resumo: string;
    interesse: string | null;
    temperatura: "quente" | "morno" | "frio";
    nota: number;
    proximoPasso: string | null;
    objecoes: string | null;
  } | null;
};

function eventText(e: DealDetail["events"][number]) {
  const d = e.data ?? {};
  switch (e.type) {
    case "created":
      return d.auto ? `Lead criado automaticamente em ${d.stage}` : `Negociação criada em ${d.stage}`;
    case "imported":
      return `Importada (${d.stage})`;
    case "stage":
      return `Mudou de ${d.from ?? "?"} para ${d.to}${d.via ? ` (${d.via === "IA" ? "pela IA" : `automático: ${d.via}`})` : ""}${d.reason ? `. Motivo: ${d.reason}` : ""}`;
    case "followup":
      return d.mode === "daily"
        ? "Follow up: diário"
        : d.mode === "date" && typeof d.date === "string"
          ? `Follow up para ${d.date.split("-").reverse().join("/")}`
          : "Tirou o follow up";
    case "lost_reason":
      return d.to ? `Motivo da perda: ${d.to}` : "Tirou o motivo da perda";
    case "assigned":
      return d.name ? `Responsável: ${d.name}` : d.userId ? "Responsável alterado" : "Ficou sem responsável";
    case "value":
      return `Valor: ${money(Number(d.from))} → ${money(Number(d.to))}`;
    case "title":
      return `Título: ${d.to}`;
    case "tags":
      if (d.tag) return `Etiqueta adicionada: ${d.tag}`;
      return `Etiquetas: ${((d.tags as string[]) ?? []).join(", ") || "nenhuma"}`;
    case "note":
      return String(d.text ?? "");
    case "interest":
      return d.to ? `Carro / interesse: ${d.to}` : "Tirou o carro / interesse";
    case "qualification":
      return d.to === "qualified"
        ? "Marcou como qualificado"
        : d.to === "disqualified"
          ? `Marcou como desqualificado${d.reason ? ` (${d.reason})` : ""}`
          : "Tirou a qualificação";
    default:
      return e.type;
  }
}

/** Etiquetas (para se organizar) ou listas de disparo (público de fluxos e campanhas) da negociação. */
function TagSection({
  kind,
  items,
  options,
  act,
}: {
  kind: "organize" | "dispatch";
  items: { id: string; name: string; color: string }[];
  options: Tag[];
  act: (body: Record<string, unknown>) => Promise<boolean>;
}) {
  const [input, setInput] = useState("");
  const dispatch = kind === "dispatch";
  const title = dispatch ? "Listas de disparo" : "Etiquetas";
  const one = dispatch ? "lista de disparo" : "etiqueta";
  const listId = `tag-options-${kind}`;
  return (
    <section
      className="rounded-[var(--radius-card)] bg-surface p-4"
      data-testid={dispatch ? "listas-disparo" : "etiquetas"}
    >
      <h3 className="mb-1 flex items-center gap-1.5 text-[13px] font-medium text-ink-2">
        {dispatch && <Send size={13} />} {title}
      </h3>
      {dispatch && (
        <p className="mb-2 text-[12px] text-ink-3">
          Quem está na lista recebe o disparo de fluxo ou campanha dela.
        </p>
      )}
      <div className="flex flex-wrap gap-1.5">
        {items.map((t) => (
          <span
            key={t.id}
            className={cx(
              "inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[12px] font-medium",
              dispatch ? "border" : "text-white",
            )}
            style={dispatch ? { borderColor: t.color, color: t.color } : { background: t.color }}
          >
            {t.name}
            <button
              type="button"
              aria-label={`Tirar ${one} ${t.name}`}
              onClick={() =>
                act({ action: "tags", kind, tags: items.filter((x) => x.id !== t.id).map((x) => x.name) })
              }
            >
              <X size={12} />
            </button>
          </span>
        ))}
        {items.length === 0 && (
          <span className="text-[14px] text-ink-3">{dispatch ? "Nenhuma" : "Nenhuma"}</span>
        )}
      </div>
      <form
        className="mt-2 flex gap-2"
        onSubmit={async (e) => {
          e.preventDefault();
          if (!input.trim()) return;
          if (await act({ action: "tags", kind, tags: [...items.map((x) => x.name), input.trim()] }))
            setInput("");
        }}
      >
        <Input
          value={input}
          onChange={(e) => setInput(e.target.value)}
          list={listId}
          placeholder={dispatch ? "Adicionar à lista" : "Adicionar etiqueta"}
          className="h-9"
          aria-label={dispatch ? "Adicionar à lista de disparo" : "Adicionar etiqueta"}
        />
        <datalist id={listId}>
          {options.map((t) => (
            <option key={t.id} value={t.name} />
          ))}
        </datalist>
        <Button size="sm" variant="secondary">
          Adicionar
        </Button>
      </form>
    </section>
  );
}

export function DealPanel({
  id,
  board,
  people,
  sources,
  tags,
  me,
  canReassign,
  canDelete,
  onClose,
  onChanged,
}: {
  id: string;
  board: { stages: { id: string; name: string }[]; showValues: boolean };
  people: Person[];
  sources: { id: string; name: string }[];
  tags: Tag[];
  me: string;
  canReassign: boolean;
  canDelete: boolean;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [d, setD] = useState<DealDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [note, setNote] = useState("");
  const [confirmDel, setConfirmDel] = useState(false);

  const reload = useCallback(async () => {
    try {
      setD(await api<DealDetail>(`/api/crm/negociacoes/${id}`));
    } catch (e) {
      setError((e as Error).message);
    }
  }, [id]);
  useEffect(() => {
    reload();
  }, [reload]);

  async function act(body: Record<string, unknown>) {
    setError(null);
    setSaved(false);
    try {
      await api(`/api/crm/negociacoes/${id}`, body);
      await reload();
      onChanged();
      return true;
    } catch (e) {
      setError((e as Error).message);
      return false;
    }
  }

  async function save(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const ok = await act({
      action: "update",
      title: String(fd.get("title") ?? ""),
      interest: String(fd.get("interest") ?? ""),
      ...(board.showValues ? { value: String(fd.get("value") ?? "") } : {}),
      sourceId: String(fd.get("sourceId") ?? "") || null,
      description: String(fd.get("description") ?? ""),
    });
    if (ok) setSaved(true);
  }

  return (
    <div
      className="fixed inset-0 z-50 flex justify-end bg-black/30"
      role="dialog"
      aria-modal="true"
      aria-label="Negociação"
    >
      <button type="button" className="hidden flex-1 md:block" aria-label="Fechar" onClick={onClose} />
      <aside className="flex h-full w-full max-w-[460px] flex-col bg-bg shadow-float">
        <div className="flex shrink-0 items-center justify-between border-b border-separator px-5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-3">
          <p className="text-[13px] font-medium text-ink-3">
            {d ? `Negociação #${d.number}` : "Carregando…"}
          </p>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-fill p-2 text-ink-2"
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
        </div>
        <div className="flex-1 overflow-y-auto overscroll-contain px-5 pt-4 pb-[max(1.25rem,env(safe-area-inset-bottom))]">
          {error && (
            <div className="mb-3">
              <Notice>{error}</Notice>
            </div>
          )}
          {d && (
            <div className="space-y-5">
              {d.contact && (
                <div className="flex items-center gap-3 rounded-[var(--radius-card)] bg-surface p-3">
                  <Avatar name={d.contact.name || d.contact.phone || "?"} size={44} />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-[16px] font-semibold">
                      {d.contact.name || formatPhone(d.contact.phone)}
                    </p>
                    <p className="truncate text-[13px] text-ink-2">{formatPhone(d.contact.phone)}</p>
                  </div>
                  {d.conversationId && (
                    <Link
                      href={`/conversas?c=${d.conversationId}`}
                      className="inline-flex h-8 items-center gap-1.5 rounded-full bg-accent px-3 text-[13px] font-medium text-white"
                    >
                      <MessageCircle size={14} /> Conversa
                    </Link>
                  )}
                </div>
              )}
              <SimulateFinancing
                name={d.contact?.name || d.title}
                phone={d.contact?.phone ?? null}
                valueCents={d.valueCents}
              />
              <div className="grid grid-cols-1 gap-3 rounded-[var(--radius-card)] bg-surface p-4">
                <Field label="Etapa">
                  <Select
                    value={d.stageId}
                    onChange={(e) => act({ action: "move", stageId: e.target.value })}
                    aria-label="Etapa"
                  >
                    {board.stages.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                    {!board.stages.some((s) => s.id === d.stageId) && (
                      <option value={d.stageId}>Outro funil</option>
                    )}
                  </Select>
                </Field>
                {d.stage?.kind === "lost" && (
                  <div data-testid="painel-motivo-perda">
                    <p className="mb-1.5 text-[13px] font-medium text-ink-2">
                      Motivo da perda
                      {d.lostReason && <span className="ml-1 text-danger">: {d.lostReason}</span>}
                    </p>
                    <LostReasonPicker
                      key={d.lostReason ?? ""}
                      compact
                      value={d.lostReason}
                      onPick={(r) => act({ action: "lost_reason", lostReason: r })}
                    />
                  </div>
                )}
                {d.stage?.kind !== "lost" && d.stage?.kind !== "won" && (
                  <FollowUpEditor
                    on={d.followUpOn}
                    daily={d.followUpDaily}
                    onSet={(body) => act({ action: "followup", ...body })}
                  />
                )}
                <Field label="Responsável">
                  {canReassign ? (
                    <Select
                      aria-label="Responsável da negociação"
                      value={d.assignedUserId ?? ""}
                      onChange={(e) => act({ action: "assign", userId: e.target.value || null })}
                    >
                      <option value="">Sem responsável</option>
                      {people.map((p) => (
                        <option key={p.id} value={p.id}>
                          {p.name}
                        </option>
                      ))}
                    </Select>
                  ) : d.assignedUserId === me ? (
                    <p className="text-[15px]">Você</p>
                  ) : d.assignedUserId ? (
                    <p className="text-[15px]">{people.find((p) => p.id === d.assignedUserId)?.name}</p>
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      onClick={() => act({ action: "assign", userId: me })}
                    >
                      Assumir para mim
                    </Button>
                  )}
                </Field>
              </div>

              <section className="rounded-[var(--radius-card)] bg-surface p-4">
                <h3 className="mb-2 text-[13px] font-medium text-ink-2">Qualificação do lead</h3>
                <QualifyButtons
                  dealId={d.id}
                  value={d.qualification}
                  reason={d.qualificationReason}
                  meta={d.qualifyMeta}
                  onChanged={() => {
                    reload();
                    onChanged();
                  }}
                />
              </section>
              {(d.adId || d.adTitle) && (
                <div
                  className="rounded-[var(--radius-card)] bg-surface px-4 py-3 text-[14px]"
                  data-testid="anuncio-negociacao"
                >
                  <p className="text-[12px] font-medium text-ink-2">
                    Veio de anúncio
                    {d.adApp
                      ? ` · ${d.adApp === "instagram" ? "Instagram" : d.adApp === "facebook" ? "Facebook" : d.adApp}`
                      : ""}
                  </p>
                  <p className="font-medium">{d.adTitle ?? `Anúncio ${d.adId}`}</p>
                  {d.adUrl && (
                    <a
                      href={d.adUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="text-[13px] text-accent underline"
                    >
                      Ver anúncio
                    </a>
                  )}
                </div>
              )}
              {d.aiSummary && (
                <div
                  className="space-y-1.5 rounded-[var(--radius-card)] bg-surface p-4 text-[14px]"
                  data-testid="resumo-negociacao"
                >
                  <p className="flex items-center justify-between gap-2">
                    <span className="font-semibold">Resumo da IA</span>
                    <span
                      className={cx(
                        "rounded-full px-2 py-0.5 text-[12px] font-semibold",
                        d.aiSummary.temperatura === "quente"
                          ? "bg-danger-soft text-danger"
                          : d.aiSummary.temperatura === "morno"
                            ? "bg-warn-soft text-warn"
                            : "bg-fill text-ink-2",
                      )}
                    >
                      {d.aiSummary.temperatura} · {d.aiSummary.nota}/10
                    </span>
                  </p>
                  {d.aiSummary.interesse && <p className="text-ink-2">Interesse: {d.aiSummary.interesse}</p>}
                  <p>{d.aiSummary.resumo}</p>
                  {d.aiSummary.objecoes && <p className="text-ink-2">Objeções: {d.aiSummary.objecoes}</p>}
                  {d.aiSummary.proximoPasso && (
                    <p className="text-ink-2">Próximo passo: {d.aiSummary.proximoPasso}</p>
                  )}
                </div>
              )}

              <form
                onSubmit={save}
                className="space-y-3 rounded-[var(--radius-card)] bg-surface p-4"
                key={`${d.id}${d.title}${d.interest ?? ""}`}
              >
                <Field label="Título">
                  <Input name="title" defaultValue={d.title} required maxLength={120} />
                </Field>
                <Field label="Carro / interesse" hint="Aparece no card do CRM.">
                  <Input
                    name="interest"
                    defaultValue={d.interest ?? ""}
                    maxLength={120}
                    placeholder="Ex.: HR-V prata 2020"
                  />
                </Field>
                {board.showValues && (
                  <Field label="Valor (R$)">
                    <Input name="value" defaultValue={centsToInput(d.valueCents)} inputMode="decimal" />
                  </Field>
                )}
                <Field label="Fonte">
                  <Select name="sourceId" defaultValue={d.sourceId ?? ""}>
                    <option value="">Sem fonte</option>
                    {sources.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.name}
                      </option>
                    ))}
                  </Select>
                </Field>
                <Field label="Descrição">
                  <textarea
                    name="description"
                    defaultValue={d.description ?? ""}
                    rows={3}
                    maxLength={4000}
                    className="w-full rounded-xl bg-fill px-3.5 py-2.5 text-[15px] outline-none focus:bg-surface focus:shadow-[0_0_0_4px_var(--accent-soft)]"
                  />
                </Field>
                {saved && <Notice tone="ok">Salvo.</Notice>}
                <Button className="w-full" variant="secondary">
                  Salvar
                </Button>
              </form>

              <TagSection
                kind="dispatch"
                items={d.tags.filter((t) => t.kind === "dispatch")}
                options={tags.filter((t) => t.kind === "dispatch")}
                act={act}
              />
              <TagSection
                kind="organize"
                items={d.tags.filter((t) => t.kind !== "dispatch")}
                options={tags.filter((t) => t.kind !== "dispatch")}
                act={act}
              />

              <DealSchedule key={d.conversationId ?? "sem"} conversationId={d.conversationId} />
              <Link
                href={`/tarefas?negociacao=${d.id}`}
                className="flex items-center justify-between rounded-[var(--radius-card)] bg-surface px-4 py-3 text-[15px] hover:bg-fill/60"
              >
                <span className="flex items-center gap-2">
                  <ListTodo size={16} className="text-ink-2" /> Tarefas desta negociação
                </span>
                <span aria-hidden className="text-ink-3">
                  ›
                </span>
              </Link>

              {d.extra && Object.keys(d.extra).length > 0 && (
                <section className="rounded-[var(--radius-card)] bg-surface p-4">
                  <h3 className="mb-2 text-[13px] font-medium text-ink-2">Campos importados</h3>
                  <dl className="space-y-1.5 text-[14px]">
                    {Object.entries(d.extra).map(([k, v]) => (
                      <div key={k} className="flex gap-2">
                        <dt className="w-40 shrink-0 text-ink-2">{k}</dt>
                        <dd className="min-w-0 break-words">{v}</dd>
                      </div>
                    ))}
                  </dl>
                </section>
              )}

              <section className="rounded-[var(--radius-card)] bg-surface p-4">
                <h3 className="mb-2 text-[13px] font-medium text-ink-2">Histórico</h3>
                <form
                  className="mb-3 flex gap-2"
                  onSubmit={async (e) => {
                    e.preventDefault();
                    if (await act({ action: "note", text: note })) setNote("");
                  }}
                >
                  <Input
                    value={note}
                    onChange={(e) => setNote(e.target.value)}
                    placeholder="Escrever uma anotação"
                    className="h-9"
                    aria-label="Anotação"
                  />
                  <Button size="sm" variant="secondary" disabled={!note.trim()}>
                    Anotar
                  </Button>
                </form>
                <ol className="space-y-2.5">
                  {d.events.map((e) => (
                    <li key={e.id} className="text-[14px]">
                      <p className={cx(e.type === "note" && "rounded-lg bg-warn-soft px-2.5 py-1.5")}>
                        {eventText(e)}
                      </p>
                      <p className="mt-0.5 text-[12px] text-ink-3">
                        {e.actorName ?? "Sistema"} ·{" "}
                        {new Date(e.createdAt).toLocaleString("pt-BR", {
                          dateStyle: "short",
                          timeStyle: "short",
                        })}
                      </p>
                    </li>
                  ))}
                </ol>
              </section>

              {canDelete && (
                <div className="pb-6">
                  {confirmDel ? (
                    <div className="space-y-2 rounded-xl bg-danger-soft p-3">
                      <p className="text-[14px] text-danger">
                        Excluir a negociação #{d.number}? O contato e as conversas continuam.
                      </p>
                      <div className="flex gap-2">
                        <Button
                          size="sm"
                          variant="danger"
                          onClick={async () => {
                            if (await act({ action: "delete" })) onClose();
                          }}
                        >
                          Excluir de vez
                        </Button>
                        <Button size="sm" variant="plain" onClick={() => setConfirmDel(false)}>
                          Cancelar
                        </Button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmDel(true)}
                      className="inline-flex items-center gap-1.5 text-[14px] font-medium text-danger"
                    >
                      <Trash2 size={15} /> Excluir negociação
                    </button>
                  )}
                </div>
              )}
            </div>
          )}
        </div>
      </aside>
    </div>
  );
}

function NewDeal({
  board,
  people,
  sources,
  canReassign,
  onClose,
  onCreated,
}: {
  board: BoardData;
  people: Person[];
  sources: { id: string; name: string }[];
  canReassign: boolean;
  onClose: () => void;
  onCreated: (id: string) => void;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ id: string }>("/api/crm/negociacoes", {
        phone: fd.get("phone"),
        contactName: fd.get("contactName"),
        title: fd.get("title"),
        interest: fd.get("interest"),
        value: fd.get("value"),
        stageId: fd.get("stageId"),
        sourceId: fd.get("sourceId"),
        ...(canReassign ? { assignedUserId: fd.get("assignedUserId") || null } : {}),
      });
      onCreated(r.id);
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
      aria-label="Nova negociação"
    >
      <form
        onSubmit={submit}
        className="max-h-[92dvh] w-full max-w-[460px] space-y-3 overflow-y-auto rounded-t-[22px] bg-surface p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-float md:rounded-[22px]"
      >
        <div className="flex items-start justify-between">
          <h2 className="text-[20px] font-semibold">Nova negociação</h2>
          <button
            type="button"
            onClick={onClose}
            className="rounded-full bg-fill p-2 text-ink-2 md:p-1.5"
            aria-label="Fechar"
          >
            <X size={18} />
          </button>
        </div>
        <Field label="Telefone do contato" hint="Se o contato já existe, ele é aproveitado.">
          <Input name="phone" required inputMode="tel" placeholder="(48) 99999-9999" autoFocus />
        </Field>
        <Field label="Nome do contato">
          <Input name="contactName" maxLength={80} />
        </Field>
        <Field label="Título (opcional)">
          <Input name="title" maxLength={120} />
        </Field>
        <Field label="Carro / interesse (opcional)">
          <Input name="interest" maxLength={120} placeholder="Ex.: Onix 2020" />
        </Field>
        {board.showValues && (
          <Field label="Valor (R$)">
            <Input name="value" inputMode="decimal" placeholder="0,00" />
          </Field>
        )}
        <Field label="Etapa">
          <Select name="stageId" defaultValue={board.stages[0]?.id}>
            {board.stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Fonte">
          <Select name="sourceId" defaultValue="">
            <option value="">Sem fonte</option>
            {sources.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        </Field>
        {canReassign && (
          <Field label="Responsável">
            <Select name="assignedUserId" defaultValue="">
              <option value="">Sem responsável</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </Select>
          </Field>
        )}
        {error && <Notice>{error}</Notice>}
        <Button size="lg" disabled={busy}>
          {busy ? "Criando…" : "Criar negociação"}
        </Button>
      </form>
    </div>
  );
}

type ImportResult = {
  total: number;
  created: number;
  skipped: number;
  contactsOnly: number;
  invalid: { line: number; reason: string }[];
  createdStages: string[];
  unknownOwners: string[];
};

function ImportDeals({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  async function send() {
    if (!file) return;
    setBusy(true);
    setError(null);
    const fd = new FormData();
    fd.set("file", file);
    try {
      setResult(await api<ImportResult>("/api/crm/importar", fd));
      onDone();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Importar negociações"
    >
      <div className="max-h-[92dvh] w-full max-w-[520px] space-y-4 overflow-y-auto rounded-t-[22px] bg-surface p-6 pb-[max(1.5rem,env(safe-area-inset-bottom))] shadow-float md:rounded-[22px]">
        <div className="flex items-start justify-between">
          <div>
            <h2 className="text-[20px] font-semibold">Importar negociações</h2>
            <p className="mt-1 text-[14px] text-ink-2">
              Aceita o arquivo de negociações exportado do sistema antigo e o modelo de importação. Funis,
              etapas, fontes e etiquetas que não existirem são criados. Reimportar o mesmo arquivo do sistema
              antigo não duplica.
            </p>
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
        {result ? (
          <div className="space-y-3">
            <Notice tone="ok">
              {result.created} negociações criadas · {result.skipped} já existiam
              {result.contactsOnly ? ` · ${result.contactsOnly} só contato` : ""}
              {result.invalid.length ? ` · ${result.invalid.length} linhas com problema` : ""}
            </Notice>
            {result.createdStages.length > 0 && (
              <div>
                <p className="mb-1 text-[13px] font-medium text-ink-2">Criados no CRM:</p>
                <div className="flex flex-wrap gap-1">
                  {result.createdStages.map((s) => (
                    <Badge key={s}>{s}</Badge>
                  ))}
                </div>
              </div>
            )}
            {result.unknownOwners.length > 0 && (
              <p className="text-[14px] text-ink-2">
                Responsáveis que não estão na equipe (ficaram sem responsável):{" "}
                {result.unknownOwners.join(", ")}. Convide essas pessoas e reatribua.
              </p>
            )}
            {result.invalid.length > 0 && (
              <ul className="max-h-40 overflow-y-auto rounded-xl bg-fill p-3 text-[13px] text-ink-2">
                {result.invalid.slice(0, 100).map((i) => (
                  <li key={i.line}>
                    Linha {i.line}: {i.reason}
                  </li>
                ))}
              </ul>
            )}
            <Button className="w-full" onClick={onClose}>
              Concluir
            </Button>
          </div>
        ) : (
          <>
            <label className="flex cursor-pointer flex-col items-center gap-2 rounded-2xl border-2 border-dashed border-separator px-4 py-8 text-center hover:bg-fill">
              <Upload size={22} className="text-ink-3" />
              <span className="text-[15px] font-medium">{file ? file.name : "Escolher arquivo .csv"}</span>
              <input
                type="file"
                accept=".csv,text/csv"
                className="sr-only"
                data-testid="deals-file"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </label>
            {error && <Notice>{error}</Notice>}
            <Button size="lg" disabled={!file || busy} onClick={send}>
              {busy ? "Importando… pode levar um minuto" : "Importar"}
            </Button>
          </>
        )}
      </div>
    </div>
  );
}

/** Follow up da negociação: nenhum, um dia marcado (com atalhos) ou todo dia. Salva na hora. */
function FollowUpEditor({
  on,
  daily,
  onSet,
}: {
  on: string | null;
  daily: boolean;
  onSet: (b: { mode: "none" | "date" | "daily"; date?: string }) => Promise<boolean>;
}) {
  const current = daily ? "daily" : on ? "date" : "none";
  const [mode, setMode] = useState<"none" | "date" | "daily">(current);
  useEffect(() => setMode(current), [current]);
  const quick: [string, number][] = [
    ["Hoje", 0],
    ["Amanhã", 1],
    ["+3 dias", 3],
    ["+7 dias", 7],
  ];
  return (
    <div data-testid="painel-follow-up">
      <div className="mb-1.5 flex items-center gap-2">
        <span className="text-[13px] font-medium text-ink-2">Follow up</span>
        <FollowUpBadge on={on} daily={daily} />
      </div>
      <div
        className="flex rounded-full bg-fill p-0.5 text-[13px] font-medium"
        role="tablist"
        aria-label="Follow up"
      >
        {(
          [
            ["none", "Nenhum"],
            ["date", "Dia marcado"],
            ["daily", "Diário"],
          ] as const
        ).map(([m, label]) => (
          <button
            key={m}
            type="button"
            role="tab"
            aria-selected={mode === m}
            onClick={() => {
              setMode(m);
              if (m !== "date") onSet({ mode: m });
            }}
            className={cx(
              "flex-1 rounded-full px-3 py-1.5",
              mode === m ? "bg-surface shadow-sm" : "text-ink-2",
            )}
          >
            {label}
          </button>
        ))}
      </div>
      {mode === "date" && (
        <div className="mt-2 flex flex-wrap items-center gap-1.5">
          <Input
            type="date"
            aria-label="Dia do follow up"
            value={on ?? ""}
            min={todaySP(-30)}
            onChange={(e) => e.target.value && onSet({ mode: "date", date: e.target.value })}
            className="h-9 w-[10.5rem]"
          />
          {quick.map(([label, plus]) => (
            <button
              key={label}
              type="button"
              onClick={() => onSet({ mode: "date", date: todaySP(plus) })}
              className={cx(
                "h-9 rounded-full px-3 text-[13px] font-medium",
                on === todaySP(plus) ? "bg-accent text-white" : "bg-fill text-ink hover:bg-fill-strong",
              )}
            >
              {label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}
