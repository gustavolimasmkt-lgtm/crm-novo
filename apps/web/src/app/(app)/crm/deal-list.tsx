"use client";

import { ArrowDown, ArrowUp, Car, Download, SlidersHorizontal, ThumbsDown, ThumbsUp } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { DISQUALIFY_REASONS } from "@/components/qualify";
import { Avatar, Button, cx, Input, Notice, Select } from "@/components/ui";
import { FollowUpBadge, LOST_REASONS, LostReasonLine, todaySP } from "./deal-extras";

const OTHER = "__outro";

type Row = {
  id: string;
  number: number;
  title: string;
  interest: string | null;
  followUpOn: string | null;
  followUpDaily: boolean;
  lostReason: string | null;
  valueCents: number | null;
  stageId: string;
  stageName: string;
  stageColor: string;
  contactName: string | null;
  contactPhone: string | null;
  assignedUserName: string | null;
  sourceName: string | null;
  qualification: "qualified" | "disqualified" | null;
  tagNames: string[];
  createdAt: string;
  lastActivityAt: string;
  idleDays: number;
};
type ListData = { total: number; page: number; pageSize: number; showValues: boolean; rows: Row[] };
type Opt = { id: string; name: string; color?: string; kind?: "organize" | "dispatch" };
type StageOpt = { id: string; name: string; kind?: string };

const brl = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "BRL" });
const date = (iso: string) =>
  new Date(iso).toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "2-digit" });
const phone = (p: string | null) => {
  const d = (p ?? "").replace(/\D/g, "").replace(/^55/, "");
  return d.length >= 10 ? `(${d.slice(0, 2)}) ${d.slice(2, -4)}-${d.slice(-4)}` : (p ?? "");
};

type Filters = {
  etapa: string;
  status: string;
  fonte: string;
  anuncio: boolean;
  de: string;
  ate: string;
  parada: string;
  ordem: string;
  dir: "asc" | "desc";
};
const EMPTY: Filters = {
  etapa: "",
  status: "",
  fonte: "",
  anuncio: false,
  de: "",
  ate: "",
  parada: "",
  ordem: "created",
  dir: "desc",
};

export function DealList({
  pipelineId,
  q,
  owner,
  tagId,
  followUp = "",
  qualification = "",
  stages,
  sources,
  tags,
  people,
  canReassign,
  canDelete,
  canExport,
  refreshKey,
  initialStage = "",
  onOpen,
  onChanged,
}: {
  pipelineId: string;
  q: string;
  owner: string;
  tagId: string;
  followUp?: string;
  qualification?: string;
  stages: StageOpt[];
  sources: Opt[];
  tags: Opt[];
  people: Opt[];
  canReassign: boolean;
  canDelete: boolean;
  canExport: boolean;
  refreshKey: number;
  /** Etapa já escolhida no filtro ao abrir (ex.: "Mais antigas na Lista" do quadro). */
  initialStage?: string;
  onOpen: (id: string) => void;
  onChanged: () => void;
}) {
  const [f, setF] = useState<Filters>(() => ({ ...EMPTY, etapa: initialStage }));
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ListData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allMatching, setAllMatching] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [showFilters, setShowFilters] = useState(false);

  const query = useMemo(() => {
    const p = new URLSearchParams({ funil: pipelineId });
    if (q.trim()) p.set("q", q.trim());
    if (owner) p.set("responsavel", owner);
    if (tagId) p.set("etiqueta", tagId);
    if (followUp) p.set("followup", followUp);
    if (qualification) p.set("qualificacao", qualification);
    for (const k of ["etapa", "status", "fonte", "de", "ate", "parada", "ordem", "dir"] as const)
      if (f[k]) p.set(k, String(f[k]));
    if (f.anuncio) p.set("anuncio", "1");
    return p.toString();
  }, [pipelineId, q, owner, tagId, followUp, qualification, f]);

  // Filtro mudou: volta para a página 1 e limpa a seleção.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reage só à troca do filtro
  useEffect(() => {
    setPage(1);
    setSelected(new Set());
    setAllMatching(false);
  }, [query]);

  const lastReq = useRef(0);
  const load = useCallback(async () => {
    // Resposta atrasada de um filtro antigo não pode sobrescrever a do filtro atual.
    const reqId = ++lastReq.current;
    try {
      const r = await fetch(`/api/crm/lista?${query}&pagina=${page}`, { cache: "no-store" });
      const j = await r.json();
      if (reqId !== lastReq.current) return;
      if (!r.ok) throw new Error(j.error ?? "Erro ao carregar.");
      setData(j);
      setError(null);
    } catch (e) {
      setError((e as Error).message);
    }
  }, [query, page]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: refreshKey força recarregar em tempo real
  useEffect(() => {
    const t = setTimeout(load, q ? 250 : 0);
    return () => clearTimeout(t);
  }, [load, q, refreshKey]);

  const set = <K extends keyof Filters>(k: K, v: Filters[K]) => setF((x) => ({ ...x, [k]: v }));
  const rows = data?.rows ?? [];
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const pageAll = rows.length > 0 && rows.every((r) => selected.has(r.id));
  const count = allMatching ? (data?.total ?? 0) : selected.size;
  const activeFilters = Object.entries(f).filter(
    ([k, v]) => v && !(k === "ordem" && v === "created") && !(k === "dir" && v === "desc"),
  ).length;

  function toggle(id: string) {
    setAllMatching(false);
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });
  }
  function togglePage() {
    setAllMatching(false);
    setSelected((s) => {
      const n = new Set(s);
      for (const r of rows) {
        if (pageAll) n.delete(r.id);
        else n.add(r.id);
      }
      return n;
    });
  }
  function sortBy(k: string) {
    setF((x) => ({ ...x, ordem: k, dir: x.ordem === k && x.dir === "desc" ? "asc" : "desc" }));
  }

  async function apply(action: Record<string, unknown>, label: string) {
    setNotice(null);
    setError(null);
    try {
      const r = await fetch("/api/crm/lista/acoes", {
        method: "POST",
        body: JSON.stringify(allMatching ? { query, action } : { ids: [...selected], action }),
      });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error ?? "Falhou.");
      setNotice(
        `${label}: ${j.done} de ${j.total}${j.failed ? ` (${j.failed} não deu: ${j.error ?? "sem permissão"})` : ""}.`,
      );
      setSelected(new Set());
      setAllMatching(false);
      await load();
      onChanged();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const SortHead = ({ k, children, right }: { k: string; children: string; right?: boolean }) => (
    <th className={cx("hidden px-2 py-2 font-medium md:table-cell", right && "text-right")}>
      <button
        type="button"
        onClick={() => sortBy(k)}
        className={cx("inline-flex items-center gap-1 uppercase tracking-wide", f.ordem === k && "text-ink")}
      >
        {children}
        {f.ordem === k && (f.dir === "desc" ? <ArrowDown size={12} /> : <ArrowUp size={12} />)}
      </button>
    </th>
  );

  return (
    <div className="flex flex-col gap-3" data-testid="lista-crm">
      <div className={cx("flex-wrap gap-2 text-[14px]", showFilters ? "flex" : "hidden sm:flex")}>
        <Select
          aria-label="Etapa"
          value={f.etapa}
          onChange={(e) => set("etapa", e.target.value)}
          className="h-9 w-full sm:w-44"
        >
          <option value="">Todas as etapas</option>
          {stages.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Situação"
          value={f.status}
          onChange={(e) => set("status", e.target.value)}
          className="h-9 w-full sm:w-48"
        >
          <option value="">Abertas e fechadas</option>
          <option value="open">Só abertas</option>
          <option value="won">Ganhas</option>
          <option value="lost">Perdidas</option>
        </Select>
        <Select
          aria-label="Fonte"
          value={f.fonte}
          onChange={(e) => set("fonte", e.target.value)}
          className="h-9 w-full sm:w-44"
        >
          <option value="">Todas as fontes</option>
          {sources.map((s) => (
            <option key={s.id} value={s.id}>
              {s.name}
            </option>
          ))}
        </Select>
        <Select
          aria-label="Parada há"
          value={f.parada}
          onChange={(e) => set("parada", e.target.value)}
          className="h-9 w-full sm:w-44"
        >
          <option value="">Qualquer atividade</option>
          {[1, 3, 7, 15, 30, 60].map((d) => (
            <option key={d} value={d}>
              Parada há {d}+ dia{d > 1 ? "s" : ""}
            </option>
          ))}
        </Select>
        {/* "Criada de ... até ..." fica junto: não quebra a linha no meio do período. */}
        <span className="flex flex-wrap items-center gap-1.5 text-ink-2">
          Criada de
          <Input
            type="date"
            aria-label="Criada de"
            value={f.de}
            onChange={(e) => set("de", e.target.value)}
            className="h-9 w-[9.5rem]"
          />
          até
          <Input
            type="date"
            aria-label="Criada até"
            value={f.ate}
            onChange={(e) => set("ate", e.target.value)}
            className="h-9 w-[9.5rem]"
          />
        </span>
        <label className="flex items-center gap-2 text-ink-2">
          <input
            type="checkbox"
            checked={f.anuncio}
            onChange={(e) => set("anuncio", e.target.checked)}
            className="size-4 accent-[var(--accent)]"
          />
          Só de anúncio
        </label>
        {activeFilters > 0 && (
          <Button size="sm" variant="plain" onClick={() => setF(EMPTY)}>
            Limpar filtros
          </Button>
        )}
      </div>
      {/* No celular esta linha vem primeiro, com o botão Filtros. */}
      <div className="order-first flex items-center gap-2 sm:order-none">
        <Button size="sm" variant="secondary" onClick={() => setShowFilters((v) => !v)} className="sm:hidden">
          <SlidersHorizontal size={14} /> Filtros{activeFilters ? ` (${activeFilters})` : ""}
        </Button>
        <div className="ml-auto flex items-center gap-2">
          <span className="text-[13px] text-ink-3" data-testid="lista-total">
            {data ? `${data.total} ${data.total === 1 ? "negociação" : "negociações"}` : "…"}
          </span>
          {canExport && (
            <a
              href={`/api/crm/lista/exportar?${query}`}
              className="inline-flex h-9 items-center gap-1.5 rounded-full bg-fill px-3 text-[13px] font-medium hover:bg-fill-strong md:h-8"
            >
              <Download size={14} /> Exportar
            </a>
          )}
        </div>
      </div>

      {error && <Notice>{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {count > 0 && (
        <BulkBar
          count={count}
          canSelectAll={pageAll && !allMatching && (data?.total ?? 0) > rows.length}
          total={data?.total ?? 0}
          onSelectAll={() => setAllMatching(true)}
          onClear={() => {
            setSelected(new Set());
            setAllMatching(false);
          }}
          stages={stages}
          people={people}
          tags={tags}
          canReassign={canReassign}
          canDelete={canDelete}
          apply={apply}
        />
      )}

      {/* No celular cada linha vira um cartão (sem rolar para o lado). */}
      <div className="overflow-x-auto rounded-[var(--radius-card)] bg-surface">
        <table className="block w-full text-[14px] md:table md:min-w-[980px]">
          <thead className="block md:table-header-group">
            <tr className="flex items-center border-b border-separator text-left text-[12px] uppercase tracking-wide text-ink-3 md:table-row">
              <th className="flex items-center gap-2 px-3 py-2 md:table-cell md:w-10">
                <input
                  type="checkbox"
                  aria-label="Selecionar a página"
                  checked={pageAll}
                  onChange={togglePage}
                  className="size-5 accent-[var(--accent)] md:size-4"
                />
                <span className="font-medium normal-case tracking-normal md:hidden">Selecionar todas</span>
              </th>
              <SortHead k="number">#</SortHead>
              <SortHead k="title">Negociação</SortHead>
              <th className="hidden px-2 py-2 font-medium md:table-cell">Etapa</th>
              <th className="hidden px-2 py-2 font-medium md:table-cell">Responsável</th>
              {data?.showValues && (
                <SortHead k="value" right>
                  Valor
                </SortHead>
              )}
              <th className="hidden px-2 py-2 font-medium md:table-cell">Fonte</th>
              <SortHead k="created">Criada</SortHead>
              <SortHead k="activity">Parada há</SortHead>
            </tr>
          </thead>
          <tbody className="block divide-y divide-separator md:table-row-group">
            {rows.map((r) => (
              <tr
                key={r.id}
                className={cx(
                  "grid cursor-pointer grid-cols-[2.75rem_minmax(0,1fr)_auto] py-1 hover:bg-fill/50 md:table-row md:py-0",
                  selected.has(r.id) && "bg-accent-soft/50",
                )}
                onClick={() => onOpen(r.id)}
                data-testid="lista-linha"
              >
                <td
                  className="row-span-2 px-3 py-2.5 md:table-cell"
                  onClick={(e) => e.stopPropagation()}
                  onKeyDown={() => {}}
                >
                  <input
                    type="checkbox"
                    aria-label={`Selecionar negociação ${r.number}`}
                    checked={allMatching || selected.has(r.id)}
                    onChange={() => toggle(r.id)}
                    className="size-5 accent-[var(--accent)] md:size-4"
                  />
                </td>
                <td className="hidden px-2 py-2.5 text-ink-3 tabular-nums md:table-cell">{r.number}</td>
                <td className="col-start-2 row-start-1 min-w-0 px-1 pt-2 md:table-cell md:max-w-[280px] md:px-2 md:py-2.5">
                  <p className="flex items-center gap-1.5 truncate font-medium">
                    <span className="truncate">{r.title}</span>
                    {r.qualification === "qualified" && (
                      <ThumbsUp size={13} className="shrink-0 text-ok" aria-label="Qualificado" />
                    )}
                    {r.qualification === "disqualified" && (
                      <ThumbsDown size={13} className="shrink-0 text-danger" aria-label="Desqualificado" />
                    )}
                  </p>
                  <p className="truncate text-[12px] text-ink-3">
                    {r.contactName && r.contactName !== r.title ? `${r.contactName} · ` : ""}
                    {phone(r.contactPhone)}
                  </p>
                  {(r.followUpDaily || r.followUpOn) && (
                    <div className="mt-0.5">
                      <FollowUpBadge on={r.followUpOn} daily={r.followUpDaily} size="sm" />
                    </div>
                  )}
                  {r.interest && (
                    <p className="flex items-center gap-1 truncate text-[12px] font-medium text-accent">
                      <Car size={12} className="shrink-0" /> {r.interest}
                    </p>
                  )}
                </td>
                <td className="col-start-2 row-start-2 min-w-0 px-1 pb-2 text-[13px] md:table-cell md:px-2 md:py-2.5 md:text-[14px]">
                  <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                    <span className="size-2 rounded-full" style={{ background: r.stageColor }} />
                    {r.stageName}
                  </span>
                  <LostReasonLine reason={r.lostReason} />
                  {r.tagNames.length > 0 && <TagChips names={r.tagNames} tags={tags} />}
                </td>
                <td className="hidden px-2 py-2.5 md:table-cell">
                  {r.assignedUserName ? (
                    <span className="inline-flex items-center gap-1.5 whitespace-nowrap">
                      <Avatar name={r.assignedUserName} size={20} /> {r.assignedUserName.split(" ")[0]}
                    </span>
                  ) : (
                    <span className="text-ink-3">Sem responsável</span>
                  )}
                </td>
                {data?.showValues && (
                  <td className="col-start-3 row-start-1 px-3 pt-2 text-right font-medium tabular-nums md:table-cell md:px-2 md:py-2.5 md:font-normal">
                    {r.valueCents ? brl.format(r.valueCents / 100) : "–"}
                  </td>
                )}
                <td className="hidden px-2 py-2.5 text-ink-2 md:table-cell">{r.sourceName ?? "–"}</td>
                <td className="hidden px-2 py-2.5 tabular-nums text-ink-2 md:table-cell">
                  {date(r.createdAt)}
                </td>
                <td
                  className={cx(
                    "col-start-3 row-start-2 self-end px-3 pb-2 text-right text-[13px] tabular-nums md:table-cell md:px-2 md:py-2.5 md:text-left md:text-[14px]",
                    r.idleDays >= 7
                      ? "font-semibold text-danger"
                      : r.idleDays >= 3
                        ? "text-warn"
                        : "text-ink-2",
                  )}
                  title={`Última atividade: ${new Date(r.lastActivityAt).toLocaleString("pt-BR")}`}
                >
                  {r.idleDays === 0 ? "hoje" : `${r.idleDays} dia${r.idleDays > 1 ? "s" : ""}`}
                </td>
              </tr>
            ))}
            {data && rows.length === 0 && (
              <tr className="block md:table-row">
                <td colSpan={9} className="block px-4 py-10 text-center text-ink-3 md:table-cell">
                  Nenhuma negociação com esses filtros.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      <p className="text-[12px] text-ink-3">
        "Parada há" conta desde a última mensagem do cliente ou mudança de etapa.
      </p>

      {pages > 1 && (
        <div className="flex items-center justify-center gap-3 text-[14px]">
          <Button size="sm" variant="secondary" disabled={page <= 1} onClick={() => setPage((p) => p - 1)}>
            Anterior
          </Button>
          <span className="text-ink-2" data-testid="lista-pagina">
            Página {page} de {pages}
          </span>
          <Button
            size="sm"
            variant="secondary"
            disabled={page >= pages}
            onClick={() => setPage((p) => p + 1)}
          >
            Próxima
          </Button>
        </div>
      )}
    </div>
  );
}

/** Barra de ações em massa: usada na Lista e no Quadro do CRM. */
/** Etiquetas na lista com a mesma cara do quadro (cor da etiqueta; lista de disparo com contorno). */
function TagChips({ names, tags }: { names: string[]; tags: Opt[] }) {
  return (
    <div className="mt-1 flex flex-wrap gap-1">
      {names.map((n) => {
        const t = tags.find((x) => x.name === n);
        const color = t?.color ?? "var(--text-3)";
        return t?.kind === "dispatch" ? (
          <span
            key={n}
            className="rounded-full border px-1.5 py-px text-[11px] font-medium"
            style={{ borderColor: color, color }}
          >
            {n}
          </span>
        ) : (
          <span
            key={n}
            className="rounded-full px-1.5 py-px text-[11px] font-medium text-white"
            style={{ background: color }}
          >
            {n}
          </span>
        );
      })}
    </div>
  );
}

export function BulkBar({
  count,
  canSelectAll,
  total,
  onSelectAll,
  onClear,
  stages,
  people,
  tags,
  canReassign,
  canDelete,
  apply,
}: {
  count: number;
  canSelectAll: boolean;
  total: number;
  onSelectAll: () => void;
  onClear: () => void;
  stages: StageOpt[];
  people: Opt[];
  tags: Opt[];
  canReassign: boolean;
  canDelete: boolean;
  apply: (action: Record<string, unknown>, label: string) => Promise<void>;
}) {
  const [kind, setKind] = useState("");
  const [value, setValue] = useState("");
  const [lostReason, setLostReason] = useState("");
  const [other, setOther] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmDel, setConfirmDel] = useState(false);
  // Celular: a barra fica presa embaixo (acima das abas) e a página ganha espaço para não cobrir a última ficha.
  useEffect(() => {
    document.documentElement.classList.add("has-bulkbar");
    return () => document.documentElement.classList.remove("has-bulkbar");
  }, []);

  async function run() {
    setBusy(true);
    try {
      if (kind === "move")
        await apply(
          { type: "move", stageId: value, ...(toLost && lostReason ? { lostReason } : {}) },
          "Movidas",
        );
      if (kind === "lost_reason")
        await apply(
          { type: "lost_reason", reason: value === OTHER ? other.trim() : value },
          "Motivo da perda",
        );
      if (kind === "followup") {
        const [mode, date] =
          value === "pick"
            ? ["date", other]
            : value === "daily" || value === "none"
              ? [value, undefined]
              : ["date", todaySP(Number(value))];
        await apply({ type: "followup", mode, ...(date ? { date } : {}) }, "Follow up");
      }
      if (kind === "assign")
        await apply({ type: "assign", userId: value === "none" ? null : value }, "Atribuídas");
      if (kind === "tag") await apply({ type: "tag", name: value }, "Etiqueta aplicada");
      if (kind === "list_add") await apply({ type: "list_add", name: value }, "Colocadas na lista");
      if (kind === "list_remove") await apply({ type: "list_remove", name: value }, "Tiradas da lista");
      if (kind === "qualified") await apply({ type: "qualify", value: "qualified" }, "Qualificadas");
      if (kind === "disqualified")
        await apply({ type: "qualify", value: "disqualified", reason: value || null }, "Desqualificadas");
      if (kind === "delete") await apply({ type: "delete" }, "Excluídas");
      setKind("");
      setValue("");
      setLostReason("");
      setOther("");
      setConfirmDel(false);
    } finally {
      setBusy(false);
    }
  }
  const needsValue =
    kind === "move" ||
    kind === "assign" ||
    kind === "tag" ||
    kind === "list_add" ||
    kind === "list_remove" ||
    kind === "lost_reason" ||
    kind === "followup";
  // "Outro motivo" e "Escolher dia" precisam do texto/data.
  const needsOther = (kind === "lost_reason" && value === OTHER) || (kind === "followup" && value === "pick");
  const lists = tags.filter((t) => t.kind === "dispatch");
  const toLost = kind === "move" && stages.find((s) => s.id === value)?.kind === "lost";
  const ready =
    kind && (!needsValue || value) && (!needsOther || other.trim()) && (kind !== "delete" || confirmDel);

  return (
    <div
      className="fixed inset-x-3 bottom-[calc(env(safe-area-inset-bottom)+60px)] z-30 flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] bg-ink px-4 py-2.5 text-[14px] text-bg shadow-float md:sticky md:inset-x-auto md:bottom-auto md:top-2 md:z-20"
      data-testid="acoes-massa"
    >
      <span className="font-semibold">
        {count} selecionada{count > 1 ? "s" : ""}
      </span>
      {canSelectAll && (
        <button type="button" className="underline" onClick={onSelectAll}>
          Selecionar todas as {total} do filtro
        </button>
      )}
      <button type="button" className="text-bg/70 underline" onClick={onClear}>
        Limpar
      </button>
      <div className="ml-auto flex flex-wrap items-center gap-2 text-ink [&_input:not([type=checkbox])]:bg-surface [&_select]:bg-surface">
        <Select
          aria-label="Ação em massa"
          value={kind}
          onChange={(e) => {
            setKind(e.target.value);
            setValue("");
            setConfirmDel(false);
          }}
          className="h-8 w-48 text-[13px]"
        >
          <option value="">Escolha a ação…</option>
          <option value="move">Mover para etapa</option>
          <option value="lost_reason">Motivo da perda (perdidas)</option>
          <option value="followup">Follow up</option>
          {canReassign && <option value="assign">Trocar responsável</option>}
          <option value="tag">Adicionar etiqueta</option>
          <option value="list_add">Colocar na lista de disparo</option>
          <option value="list_remove">Tirar da lista de disparo</option>
          <option value="qualified">Marcar qualificado</option>
          <option value="disqualified">Marcar desqualificado</option>
          {canDelete && <option value="delete">Excluir</option>}
        </Select>
        {kind === "move" && (
          <Select
            aria-label="Etapa de destino"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-44 text-[13px]"
          >
            <option value="">Etapa…</option>
            {stages.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </Select>
        )}
        {toLost && (
          <Select
            aria-label="Motivo da perda"
            value={lostReason}
            onChange={(e) => setLostReason(e.target.value)}
            className="h-8 w-48 text-[13px]"
          >
            <option value="">Motivo da perda…</option>
            {LOST_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        )}
        {kind === "lost_reason" && (
          <Select
            aria-label="Motivo da perda em massa"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-48 text-[13px]"
          >
            <option value="">Motivo…</option>
            {LOST_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
            <option value={OTHER}>Outro motivo…</option>
          </Select>
        )}
        {kind === "lost_reason" && value === OTHER && (
          <Input
            aria-label="Outro motivo"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            maxLength={200}
            placeholder="Escreva o motivo"
            className="h-8 w-48 text-[13px]"
          />
        )}
        {kind === "followup" && (
          <Select
            aria-label="Follow up em massa"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-44 text-[13px]"
          >
            <option value="">Quando…</option>
            <option value="0">Hoje</option>
            <option value="1">Amanhã</option>
            <option value="3">Daqui 3 dias</option>
            <option value="7">Daqui 7 dias</option>
            <option value="pick">Escolher dia…</option>
            <option value="daily">Diário</option>
            <option value="none">Tirar follow up</option>
          </Select>
        )}
        {kind === "followup" && value === "pick" && (
          <Input
            type="date"
            aria-label="Dia do follow up em massa"
            value={other}
            onChange={(e) => setOther(e.target.value)}
            className="h-8 w-40 text-[13px]"
          />
        )}
        {kind === "assign" && (
          <Select
            aria-label="Novo responsável"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-44 text-[13px]"
          >
            <option value="">Responsável…</option>
            <option value="none">Sem responsável</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </Select>
        )}
        {kind === "tag" && (
          <>
            <Input
              aria-label="Etiqueta para aplicar"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              list="bulk-tags"
              placeholder="Etiqueta"
              className="h-8 w-40 text-[13px]"
            />
            <datalist id="bulk-tags">
              {tags
                .filter((t) => t.kind !== "dispatch")
                .map((t) => (
                  <option key={t.id} value={t.name} />
                ))}
            </datalist>
          </>
        )}
        {(kind === "list_add" || kind === "list_remove") && (
          <>
            <Input
              aria-label="Lista de disparo"
              value={value}
              onChange={(e) => setValue(e.target.value)}
              list="bulk-lists"
              placeholder="Lista de disparo"
              className="h-8 w-44 text-[13px]"
            />
            <datalist id="bulk-lists">
              {lists.map((t) => (
                <option key={t.id} value={t.name} />
              ))}
            </datalist>
          </>
        )}
        {kind === "disqualified" && (
          <Select
            aria-label="Motivo"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            className="h-8 w-48 text-[13px]"
          >
            <option value="">Motivo (opcional)</option>
            {DISQUALIFY_REASONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </Select>
        )}
        {kind === "delete" && (
          <label className="flex items-center gap-1.5 text-bg">
            <input
              type="checkbox"
              checked={confirmDel}
              onChange={(e) => setConfirmDel(e.target.checked)}
              className="size-4"
            />
            Excluir de vez {count}
          </label>
        )}
        <Button
          size="sm"
          disabled={!ready || busy}
          onClick={run}
          variant={kind === "delete" ? "danger" : "primary"}
        >
          {busy ? "Aplicando…" : "Aplicar"}
        </Button>
      </div>
    </div>
  );
}
