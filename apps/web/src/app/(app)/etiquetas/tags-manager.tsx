"use client";

import { ExternalLink, GitMerge, Pencil, Plus, Search, Send, Tag, Trash2, Zap } from "lucide-react";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { Button, cx, Input, Notice, Select } from "@/components/ui";

type Kind = "organize" | "dispatch";
type TagRow = {
  id: string;
  name: string;
  color: string;
  kind: Kind;
  deals: number;
  openDeals: number;
  flows: { id: string; name: string; active: boolean }[];
  campaigns: number;
};
type Draft = { id?: string; name: string; color: string; kind: Kind };
type Confirm = { type: "delete" | "merge"; ids: string[] } | null;

const COLORS = [
  "#0071e3",
  "#34c759",
  "#ff9500",
  "#ff3b30",
  "#af52de",
  "#5ac8fa",
  "#ffcc00",
  "#ff2d55",
  "#a2845e",
  "#8e8e93",
];
const unused = (t: TagRow) => t.deals === 0 && t.flows.length === 0 && t.campaigns === 0;
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

async function call<T>(url: string, body?: unknown): Promise<T> {
  const r = await fetch(url, body === undefined ? undefined : { method: "POST", body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error((j as { error?: string }).error ?? "Algo deu errado.");
  return j as T;
}

/** Tela Etiquetas: ver quanto cada uma é usada, criar, editar, juntar repetidas e apagar. */
export function TagsManager({ initial }: { initial: TagRow[] }) {
  const [list, setList] = useState(initial);
  const [q, setQ] = useState("");
  const [tab, setTab] = useState<"all" | Kind>("all");
  const [sort, setSort] = useState<"uso" | "nome" | "sem-uso">("uso");
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [draft, setDraft] = useState<Draft | null>(null);
  const [confirm, setConfirm] = useState<Confirm>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function reload() {
    setList(await call<TagRow[]>("/api/etiquetas"));
  }
  // Voltar para a tela (ex.: do CRM) pode trazer a lista guardada pelo navegador: atualiza ao abrir.
  // biome-ignore lint/correctness/useExhaustiveDependencies: só ao montar
  useEffect(() => {
    reload().catch(() => {});
  }, []);
  async function run(fn: () => Promise<string | undefined>) {
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const msg = await fn();
      await reload();
      if (msg) setNotice(msg);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const shown = useMemo(() => {
    const term = q.trim().toLowerCase();
    const rows = list.filter(
      (t) => (tab === "all" || t.kind === tab) && (!term || t.name.toLowerCase().includes(term)),
    );
    return rows.sort((a, b) =>
      sort === "nome"
        ? a.name.localeCompare(b.name, "pt-BR")
        : sort === "sem-uso"
          ? a.deals - b.deals || a.name.localeCompare(b.name, "pt-BR")
          : b.deals - a.deals || a.name.localeCompare(b.name, "pt-BR"),
    );
  }, [list, q, tab, sort]);

  const counts = {
    organize: list.filter((t) => t.kind === "organize").length,
    dispatch: list.filter((t) => t.kind === "dispatch").length,
  };
  const unusedIds = list.filter(unused).map((t) => t.id);
  const sel = [...selected].filter((id) => list.some((t) => t.id === id));
  const toggle = (id: string) =>
    setSelected((s) => {
      const n = new Set(s);
      if (n.has(id)) n.delete(id);
      else n.add(id);
      return n;
    });

  function save(d: Draft) {
    run(async () => {
      await call("/api/etiquetas", d);
      setDraft(null);
      return d.id ? "Salvo." : `"${d.name.trim()}" criada.`;
    });
  }

  return (
    <div className="space-y-4">
      <header className="flex items-start justify-between gap-3">
        <div>
          <h1 className="large-title">Etiquetas</h1>
          <p className="text-[15px] text-ink-2">
            {plural(counts.organize, "etiqueta", "etiquetas")} ·{" "}
            {plural(counts.dispatch, "lista de disparo", "listas de disparo")}
          </p>
        </div>
        <Button
          onClick={() =>
            setDraft({
              name: "",
              color: COLORS[0] as string,
              kind: tab === "dispatch" ? "dispatch" : "organize",
            })
          }
          aria-label="Nova etiqueta"
          className="mt-1 shrink-0"
        >
          <Plus size={17} /> <span className="hidden sm:inline">Nova</span>
        </Button>
      </header>
      <p className="text-[13px] text-ink-3">
        Etiqueta é para se organizar no CRM. Lista de disparo é o público dos disparos de fluxo e campanha.
      </p>

      {draft && !draft.id && (
        <TagForm
          draft={draft}
          busy={busy}
          onChange={setDraft}
          onSave={save}
          onCancel={() => setDraft(null)}
        />
      )}

      <div className="space-y-2 md:flex md:items-center md:gap-2 md:space-y-0">
        <div className="relative md:flex-1">
          <Search
            size={16}
            className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-ink-3"
          />
          <Input
            value={q}
            onChange={(e) => setQ(e.target.value)}
            placeholder="Buscar etiqueta"
            aria-label="Buscar etiqueta"
            className="h-10 pl-9 md:h-9"
          />
        </div>
        <div className="flex gap-2">
          <div className="flex shrink-0 rounded-full bg-fill p-0.5 text-[13px] font-medium" role="tablist">
            {(
              [
                ["all", "Todas"],
                ["organize", "Etiquetas"],
                ["dispatch", "Listas"],
              ] as const
            ).map(([id, label]) => (
              <button
                key={id}
                type="button"
                role="tab"
                aria-selected={tab === id}
                onClick={() => setTab(id)}
                className={cx(
                  "rounded-full px-3 py-1.5 md:py-1",
                  tab === id ? "bg-surface shadow-sm" : "text-ink-2",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          <Select
            aria-label="Ordenar"
            value={sort}
            onChange={(e) => setSort(e.target.value as typeof sort)}
            className="h-9 w-auto min-w-0 flex-1 text-[14px] md:w-44 md:flex-none"
          >
            <option value="uso">Mais usadas</option>
            <option value="nome">Nome</option>
            <option value="sem-uso">Menos usadas</option>
          </Select>
        </div>
      </div>

      {error && <Notice>{error}</Notice>}
      {notice && <Notice tone="ok">{notice}</Notice>}

      {sel.length > 0 ? (
        <div
          className="sticky top-12 z-10 flex flex-wrap items-center gap-2 rounded-[var(--radius-card)] bg-accent-soft px-3 py-2 text-[14px] md:top-2"
          data-testid="barra-selecao"
        >
          <span className="font-medium text-accent">{plural(sel.length, "selecionada", "selecionadas")}</span>
          <div className="ml-auto flex gap-2">
            {sel.length > 1 && (
              <Button size="sm" variant="secondary" onClick={() => setConfirm({ type: "merge", ids: sel })}>
                <GitMerge size={14} /> Juntar
              </Button>
            )}
            <Button size="sm" variant="danger" onClick={() => setConfirm({ type: "delete", ids: sel })}>
              <Trash2 size={14} /> Apagar
            </Button>
            <Button size="sm" variant="plain" onClick={() => setSelected(new Set())}>
              Limpar
            </Button>
          </div>
        </div>
      ) : (
        unusedIds.length > 0 && (
          <div className="flex items-center gap-2 text-[13px] text-ink-2">
            <span>{plural(unusedIds.length, "etiqueta sem uso", "etiquetas sem uso")}.</span>
            <Button size="sm" variant="plain" onClick={() => setConfirm({ type: "delete", ids: unusedIds })}>
              Apagar as sem uso
            </Button>
          </div>
        )
      )}

      <ul
        className="divide-y divide-separator overflow-hidden rounded-[var(--radius-card)] bg-surface"
        data-testid="etiquetas-lista"
      >
        {shown.map((t) =>
          draft?.id === t.id ? (
            <li key={t.id} className="p-3">
              <TagForm
                draft={draft}
                busy={busy}
                onChange={setDraft}
                onSave={save}
                onCancel={() => setDraft(null)}
              />
            </li>
          ) : (
            <li key={t.id} className="flex items-start gap-3 px-3 py-3" data-testid="etiqueta">
              <input
                type="checkbox"
                aria-label={`Selecionar ${t.name}`}
                checked={selected.has(t.id)}
                onChange={() => toggle(t.id)}
                className="mt-1 size-5 shrink-0 accent-[var(--accent)] md:size-4"
              />
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5">
                  {t.kind === "dispatch" ? (
                    <span
                      className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[13px] font-medium"
                      style={{ borderColor: t.color, color: t.color }}
                    >
                      <Send size={11} /> {t.name}
                    </span>
                  ) : (
                    <span
                      className="rounded-full px-2 py-0.5 text-[13px] font-medium text-white"
                      style={{ background: t.color }}
                    >
                      {t.name}
                    </span>
                  )}
                  {t.kind === "dispatch" && <span className="text-[12px] text-ink-3">Lista de disparo</span>}
                </p>
                <p className="mt-1 text-[13px] text-ink-2">
                  {t.deals === 0
                    ? "Nenhuma negociação"
                    : `${plural(t.deals, "negociação", "negociações")} · ${t.openDeals} ${t.openDeals === 1 ? "aberta" : "abertas"}`}
                  {t.campaigns > 0 && ` · ${plural(t.campaigns, "campanha", "campanhas")} em andamento`}
                </p>
                {t.flows.map((f) => (
                  <p key={f.id} className="mt-0.5 flex items-center gap-1 text-[12px] text-accent">
                    <Zap size={12} /> Começa o fluxo {f.name}
                    {!f.active && <span className="text-ink-3">(desligado)</span>}
                  </p>
                ))}
              </div>
              <div className="flex shrink-0 items-center gap-0.5">
                {t.deals > 0 && (
                  <Link
                    href={`/crm?ver=lista&etiqueta=${t.id}`}
                    aria-label={`Ver negociações com ${t.name}`}
                    title="Ver no CRM"
                    className="rounded-full p-2 text-ink-2 hover:bg-fill"
                  >
                    <ExternalLink size={16} />
                  </Link>
                )}
                <IconBtn label={`Editar ${t.name}`} onClick={() => setDraft({ ...t })}>
                  <Pencil size={16} />
                </IconBtn>
                {list.length > 1 && (
                  <IconBtn
                    label={`Juntar ${t.name} com outra`}
                    onClick={() => setConfirm({ type: "merge", ids: [t.id] })}
                  >
                    <GitMerge size={16} />
                  </IconBtn>
                )}
                <IconBtn
                  label={`Apagar ${t.name}`}
                  danger
                  onClick={() => setConfirm({ type: "delete", ids: [t.id] })}
                >
                  <Trash2 size={16} />
                </IconBtn>
              </div>
            </li>
          ),
        )}
        {shown.length === 0 && (
          <li className="flex flex-col items-center gap-2 px-4 py-10 text-center text-[14px] text-ink-3">
            <Tag size={22} />
            {list.length === 0 ? "Nenhuma etiqueta ainda. Crie em Nova." : "Nenhuma etiqueta com essa busca."}
          </li>
        )}
      </ul>

      {confirm && (
        <ConfirmDialog
          confirm={confirm}
          list={list}
          busy={busy}
          onClose={() => setConfirm(null)}
          onDelete={(ids) =>
            run(async () => {
              const r = await call<{ deleted: number; flowsOff: number }>("/api/etiquetas/apagar", { ids });
              setConfirm(null);
              setSelected(new Set());
              return `${plural(r.deleted, "etiqueta apagada", "etiquetas apagadas")}.${r.flowsOff ? ` ${plural(r.flowsOff, "fluxo desligado", "fluxos desligados")} (ficou sem gatilho).` : ""}`;
            })
          }
          onMerge={(fromIds, intoId) =>
            run(async () => {
              await call("/api/etiquetas/juntar", { fromIds, intoId });
              setConfirm(null);
              setSelected(new Set());
              return `Juntadas em "${list.find((t) => t.id === intoId)?.name ?? ""}".`;
            })
          }
        />
      )}
    </div>
  );
}

function IconBtn({
  label,
  danger,
  onClick,
  children,
}: {
  label: string;
  danger?: boolean;
  onClick: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cx("rounded-full p-2 hover:bg-fill", danger ? "text-danger" : "text-ink-2")}
    >
      {children}
    </button>
  );
}

function TagForm({
  draft,
  busy,
  onChange,
  onSave,
  onCancel,
}: {
  draft: Draft;
  busy: boolean;
  onChange: (d: Draft) => void;
  onSave: (d: Draft) => void;
  onCancel: () => void;
}) {
  return (
    <form
      className="space-y-3 rounded-[var(--radius-card)] bg-surface p-3 md:p-4"
      data-testid="form-etiqueta"
      onSubmit={(e) => {
        e.preventDefault();
        onSave(draft);
      }}
    >
      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          autoFocus
          required
          maxLength={40}
          value={draft.name}
          onChange={(e) => onChange({ ...draft, name: e.target.value })}
          placeholder="Nome, ex.: Feirão Sicoob"
          aria-label="Nome da etiqueta"
          className="h-10 sm:flex-1"
        />
        <Select
          aria-label="Tipo"
          value={draft.kind}
          onChange={(e) => onChange({ ...draft, kind: e.target.value as Kind })}
          className="h-10 sm:w-48"
        >
          <option value="organize">Etiqueta</option>
          <option value="dispatch">Lista de disparo</option>
        </Select>
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {COLORS.map((c) => (
          <button
            key={c}
            type="button"
            aria-pressed={draft.color.toLowerCase() === c}
            aria-label={`Cor ${c}`}
            onClick={() => onChange({ ...draft, color: c })}
            className={cx(
              "size-8 rounded-full ring-offset-2 ring-offset-[var(--surface)] md:size-7",
              draft.color.toLowerCase() === c && "ring-2 ring-ink",
            )}
            style={{ background: c }}
          />
        ))}
        <input
          type="color"
          value={draft.color}
          onChange={(e) => onChange({ ...draft, color: e.target.value })}
          aria-label="Outra cor"
          title="Outra cor"
          className="size-8 cursor-pointer rounded-full border-0 bg-transparent md:size-7"
        />
      </div>
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={busy || !draft.name.trim()}>
          {draft.id ? "Salvar" : "Criar"}
        </Button>
        <Button type="button" size="sm" variant="plain" onClick={onCancel}>
          Cancelar
        </Button>
      </div>
    </form>
  );
}

function ConfirmDialog({
  confirm,
  list,
  busy,
  onClose,
  onDelete,
  onMerge,
}: {
  confirm: NonNullable<Confirm>;
  list: TagRow[];
  busy: boolean;
  onClose: () => void;
  onDelete: (ids: string[]) => void;
  onMerge: (fromIds: string[], intoId: string) => void;
}) {
  const items = list.filter((t) => confirm.ids.includes(t.id));
  // Juntar várias: fica a mais usada. Juntar uma: escolhe com qual.
  const options = confirm.ids.length > 1 ? items : list.filter((t) => !confirm.ids.includes(t.id));
  const [intoId, setIntoId] = useState([...options].sort((a, b) => b.deals - a.deals)[0]?.id ?? "");
  const deals = items.reduce((n, t) => n + t.deals, 0);
  const flows = items.flatMap((t) => t.flows);
  const campaigns = items.reduce((n, t) => n + t.campaigns, 0);
  const into = list.find((t) => t.id === intoId);
  const fromIds = confirm.ids.filter((id) => id !== intoId);
  const title =
    confirm.type === "delete"
      ? items.length === 1
        ? `Apagar "${items[0]?.name}"?`
        : `Apagar ${items.length} etiquetas?`
      : "Juntar etiquetas";

  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label={title}
    >
      <button type="button" className="absolute inset-0" aria-label="Fechar" onClick={onClose} />
      <div className="relative w-full max-w-[440px] space-y-4 rounded-t-[22px] bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-float md:rounded-[22px]">
        <h2 className="title-2">{title}</h2>
        {confirm.type === "delete" ? (
          <div className="space-y-2 text-[15px] text-ink-2">
            {items.length > 1 && items.length <= 8 && (
              <p className="flex flex-wrap gap-1">
                {items.map((t) => (
                  <span key={t.id} className="rounded-full bg-fill px-2 py-0.5 text-[13px]">
                    {t.name}
                  </span>
                ))}
              </p>
            )}
            <p>
              {deals > 0
                ? `Sai de ${plural(deals, "negociação", "negociações")}. As negociações continuam, só sem essa etiqueta.`
                : "Não está em nenhuma negociação."}
            </p>
            {campaigns > 0 && (
              <p>Sai também do público de {plural(campaigns, "campanha", "campanhas")} em andamento.</p>
            )}
            {flows.length > 0 && (
              <p className="text-danger">
                {flows.length === 1
                  ? `O fluxo "${flows[0]?.name}" começa`
                  : `Os fluxos ${flows.map((f) => `"${f.name}"`).join(", ")} começam`}{" "}
                por ela e {flows.length === 1 ? "vai ser desligado" : "vão ser desligados"}.
              </p>
            )}
            <p className="text-[13px] text-ink-3">Não dá para desfazer.</p>
          </div>
        ) : (
          <div className="space-y-3 text-[15px] text-ink-2">
            <div>
              <span className="mb-1.5 block text-[13px] font-medium">Fica a etiqueta</span>
              <Select
                value={intoId}
                onChange={(e) => setIntoId(e.target.value)}
                aria-label="Etiqueta que fica"
              >
                {options.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({t.deals})
                  </option>
                ))}
              </Select>
            </div>
            <p>
              {fromIds.length === 1
                ? `As negociações de "${list.find((t) => t.id === fromIds[0])?.name}"`
                : `As negociações das outras ${fromIds.length}`}{" "}
              passam a ter "{into?.name}", sem repetir. Fluxos e campanhas que usavam{" "}
              {fromIds.length === 1 ? "ela" : "elas"} passam a usar "{into?.name}". Depois{" "}
              {fromIds.length === 1 ? "ela é apagada" : "elas são apagadas"}.
            </p>
          </div>
        )}
        <div className="flex gap-2">
          {confirm.type === "delete" ? (
            <Button variant="danger" className="flex-1" disabled={busy} onClick={() => onDelete(confirm.ids)}>
              {busy ? "Apagando..." : "Apagar"}
            </Button>
          ) : (
            <Button
              className="flex-1"
              disabled={busy || !intoId || fromIds.length === 0}
              onClick={() => onMerge(fromIds, intoId)}
            >
              {busy ? "Juntando..." : "Juntar"}
            </Button>
          )}
          <Button variant="secondary" className="flex-1" onClick={onClose}>
            Cancelar
          </Button>
        </div>
      </div>
    </div>
  );
}
