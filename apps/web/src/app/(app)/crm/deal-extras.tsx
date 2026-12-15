"use client";

import { CalendarClock, Repeat, XCircle } from "lucide-react";
import { useState } from "react";
import { Button, cx, Input } from "@/components/ui";

/** Motivos de perda sugeridos (iguais aos do servidor; dá para escrever outro). */
export const LOST_REASONS = [
  "Comprou em outra loja",
  "Sem crédito aprovado",
  "Achou caro",
  "Desistiu de comprar",
  "Parou de responder",
  "Carro já vendido",
  "Não aceitamos a troca",
  "Procurava outro carro",
];

/** Hoje no horário de Brasília (AAAA-MM-DD). */
export function todaySP(plusDays = 0) {
  const d = new Date(Date.now() + plusDays * 86_400_000);
  return d.toLocaleDateString("en-CA", { timeZone: "America/Sao_Paulo" });
}
const br = (iso: string) => iso.split("-").reverse().slice(0, 2).join("/");

/** Estado do follow up para cores e textos. */
export function followUpState(on: string | null, daily: boolean) {
  if (daily) return { tone: "daily" as const, label: "Follow up diário" };
  if (!on) return null;
  const today = todaySP();
  if (on < today) return { tone: "late" as const, label: `Follow up atrasado (${br(on)})` };
  if (on === today) return { tone: "today" as const, label: "Follow up hoje" };
  if (on === todaySP(1)) return { tone: "soon" as const, label: "Follow up amanhã" };
  return { tone: "soon" as const, label: `Follow up ${br(on)}` };
}

/** Selo de follow up no card do CRM, na lista e na conversa. */
export function FollowUpBadge({
  on,
  daily,
  size = "md",
}: {
  on: string | null;
  daily: boolean;
  size?: "sm" | "md";
}) {
  const st = followUpState(on, daily);
  if (!st) return null;
  return (
    <span
      data-testid="follow-up"
      className={cx(
        "inline-flex max-w-full items-center gap-1 rounded-full font-semibold",
        size === "sm" ? "px-1.5 py-0.5 text-[11px]" : "px-2 py-0.5 text-[12px]",
        // No escuro as cores de status são claras: texto escuro para dar leitura.
        st.tone === "late" && "bg-danger text-white dark:text-black",
        st.tone === "today" && "bg-warn text-white dark:text-black",
        st.tone === "daily" && "bg-accent text-white dark:text-black",
        st.tone === "soon" && "bg-fill text-ink-2",
      )}
    >
      {daily ? <Repeat size={size === "sm" ? 10 : 12} /> : <CalendarClock size={size === "sm" ? 10 : 12} />}
      <span className="truncate">{st.label}</span>
    </span>
  );
}

/** Motivo da perda no card e na lista. */
export function LostReasonLine({ reason }: { reason: string | null }) {
  if (!reason) return null;
  return (
    <p className="mt-1 flex items-center gap-1 text-[12px] text-danger" data-testid="motivo-perda">
      <XCircle size={12} className="shrink-0" />
      <span className="truncate">{reason}</span>
    </p>
  );
}

/** Escolher o motivo da perda: sugestões ou texto livre. */
export function LostReasonPicker({
  value,
  onPick,
  compact = false,
}: {
  value: string | null;
  onPick: (reason: string | null) => void;
  compact?: boolean;
}) {
  const custom = value && !LOST_REASONS.includes(value) ? value : "";
  const [other, setOther] = useState(custom);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-1.5">
        {LOST_REASONS.map((r) => (
          <button
            key={r}
            type="button"
            aria-pressed={value === r}
            onClick={() => onPick(value === r ? null : r)}
            className={cx(
              "rounded-full px-3 font-medium",
              compact ? "h-8 text-[13px]" : "h-9 text-[14px]",
              value === r ? "bg-danger text-white" : "bg-fill text-ink hover:bg-fill-strong",
            )}
          >
            {r}
          </button>
        ))}
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          if (other.trim()) onPick(other.trim());
        }}
      >
        <Input
          value={other}
          onChange={(e) => setOther(e.target.value)}
          maxLength={200}
          placeholder="Outro motivo"
          aria-label="Outro motivo da perda"
          className="h-9"
        />
        <Button size="sm" variant="secondary" disabled={!other.trim()}>
          Usar
        </Button>
      </form>
    </div>
  );
}

/** Janela ao mover para Perdido: pede o motivo (dá para pular). */
export function LostReasonDialog({
  dealTitle,
  onConfirm,
  onCancel,
}: {
  dealTitle: string;
  onConfirm: (reason: string | null) => void;
  onCancel: () => void;
}) {
  return (
    <div
      className="fixed inset-0 z-50 flex items-end justify-center bg-black/40 md:items-center md:p-6"
      role="dialog"
      aria-modal="true"
      aria-label="Motivo da perda"
    >
      <button type="button" className="absolute inset-0" aria-label="Fechar" onClick={onCancel} />
      <div className="relative w-full max-w-[460px] space-y-4 rounded-t-[22px] bg-surface p-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] shadow-float md:rounded-[22px]">
        <div>
          <h2 className="title-2">Por que perdeu?</h2>
          <p className="text-[14px] text-ink-2">{dealTitle}</p>
        </div>
        <LostReasonPicker value={null} onPick={(r) => r && onConfirm(r)} />
        <div className="flex gap-2">
          <Button variant="secondary" className="flex-1" onClick={() => onConfirm(null)}>
            Pular
          </Button>
          <Button variant="plain" className="flex-1" onClick={onCancel}>
            Cancelar
          </Button>
        </div>
      </div>
    </div>
  );
}
