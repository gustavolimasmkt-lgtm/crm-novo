"use client";

import { BellRing } from "lucide-react";
import { useEffect, useState } from "react";
import { Button, Notice } from "@/components/ui";

type State = "loading" | "unsupported" | "install" | "denied" | "off" | "on";

function keyBytes(base64: string) {
  const pad = "=".repeat((4 - (base64.length % 4)) % 4);
  const raw = atob((base64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

async function registration() {
  return (await navigator.serviceWorker.getRegistration()) ?? navigator.serviceWorker.register("/sw.js");
}

/** Notificação no celular (mesmo com o CRM fechado) quando o WhatsApp da loja cair. */
export function PushAlerts() {
  const [state, setState] = useState<State>("loading");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  useEffect(() => {
    const ios = /iphone|ipad|ipod/i.test(navigator.userAgent);
    const standalone = window.matchMedia("(display-mode: standalone)").matches;
    if (
      !("serviceWorker" in navigator) ||
      !("PushManager" in window) ||
      typeof Notification === "undefined"
    ) {
      // No iPhone os avisos só existem com o CRM adicionado à Tela de Início.
      setState(ios && !standalone ? "install" : "unsupported");
      return;
    }
    if (Notification.permission === "denied") {
      setState("denied");
      return;
    }
    registration()
      .then((r) => r.pushManager.getSubscription())
      .then((s) => setState(s ? "on" : "off"))
      .catch(() => setState("off"));
  }, []);

  async function enable() {
    setBusy(true);
    setMsg(null);
    try {
      const perm = await Notification.requestPermission();
      if (perm !== "granted") {
        setState(perm === "denied" ? "denied" : "off");
        return;
      }
      const { publicKey } = (await (await fetch("/api/avisos", { cache: "no-store" })).json()) as {
        publicKey: string;
      };
      const reg = await registration();
      await navigator.serviceWorker.ready;
      const sub =
        (await reg.pushManager.getSubscription()) ??
        (await reg.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: keyBytes(publicKey),
        }));
      const r = await fetch("/api/avisos", {
        method: "POST",
        body: JSON.stringify({ subscription: sub.toJSON() }),
      });
      if (!r.ok) throw new Error(((await r.json().catch(() => ({}))) as { error?: string }).error);
      setState("on");
      setMsg({ ok: true, text: "Pronto. Toque em Enviar teste para ver como chega." });
    } catch (e) {
      setMsg({ ok: false, text: (e as Error).message || "Não foi possível ligar os avisos neste aparelho." });
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    setMsg(null);
    try {
      const sub = await (await registration()).pushManager.getSubscription();
      if (sub) {
        await fetch("/api/avisos", { method: "DELETE", body: JSON.stringify({ endpoint: sub.endpoint }) });
        await sub.unsubscribe();
      }
      setState("off");
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    setMsg(null);
    const r = await fetch("/api/avisos", { method: "POST", body: JSON.stringify({ action: "teste" }) });
    const j = (await r.json().catch(() => ({}))) as { error?: string };
    setMsg(
      r.ok
        ? { ok: true, text: "Aviso enviado. Deve chegar em alguns segundos." }
        : { ok: false, text: j.error ?? "Falhou." },
    );
    setBusy(false);
  }

  return (
    <section className="space-y-3 rounded-[var(--radius-card)] bg-surface p-5" data-testid="avisos-celular">
      <div className="flex items-center gap-2">
        <BellRing size={18} className="text-accent" />
        <h2 className="text-[17px] font-semibold">Aviso no celular se o WhatsApp cair</h2>
      </div>
      <p className="text-[13px] text-ink-2">
        Chega como notificação, mesmo com o CRM fechado, quando o WhatsApp da loja ficar mais de 2 minutos
        desconectado, e de novo quando voltar. Vale para este aparelho.
      </p>
      {state === "install" && (
        <p className="text-[14px]">
          No iPhone, primeiro adicione o CRM à Tela de Início (veja acima) e abra pelo ícone. Depois volte
          aqui para ligar os avisos.
        </p>
      )}
      {state === "unsupported" && <p className="text-[14px] text-ink-2">Este navegador não recebe avisos.</p>}
      {state === "denied" && (
        <p className="text-[14px]">
          Os avisos estão bloqueados para o CRM neste aparelho. Libere nos ajustes do navegador (ou do iPhone,
          em Ajustes &gt; Notificações) e volte aqui.
        </p>
      )}
      {state === "off" && (
        <Button size="sm" onClick={enable} disabled={busy}>
          Ligar avisos neste aparelho
        </Button>
      )}
      {state === "on" && (
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[14px] text-ok">Avisos ligados neste aparelho.</span>
          <Button size="sm" variant="secondary" onClick={test} disabled={busy}>
            Enviar teste
          </Button>
          <Button size="sm" variant="plain" onClick={disable} disabled={busy}>
            Desligar
          </Button>
        </div>
      )}
      {msg && <Notice tone={msg.ok ? "ok" : "danger"}>{msg.text}</Notice>}
    </section>
  );
}
