"use client";

import { Building2, ImagePlus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Input, Notice } from "@/components/ui";

/** Reduz a imagem para um quadrado de 512 px (cabe inteira, fundo transparente). */
async function squareLogo(file: File): Promise<Blob> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((ok, fail) => {
      const i = new Image();
      i.onload = () => ok(i);
      i.onerror = () => fail(new Error("Não consegui abrir essa imagem."));
      i.src = url;
    });
    const size = 512;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (!ctx) throw new Error("Seu navegador não conseguiu preparar a imagem.");
    const k = Math.min(size / img.naturalWidth, size / img.naturalHeight);
    const w = img.naturalWidth * k;
    const h = img.naturalHeight * k;
    ctx.drawImage(img, (size - w) / 2, (size - h) / 2, w, h);
    const png = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/png"));
    if (png && png.size <= 900_000) return png;
    const jpg = await new Promise<Blob | null>((ok) => c.toBlob(ok, "image/jpeg", 0.88));
    if (!jpg) throw new Error("Não consegui preparar a imagem.");
    return jpg;
  } finally {
    URL.revokeObjectURL(url);
  }
}

/** Nome e logo da empresa (só administrador). O logo aparece no menu e no ícone do app. */
export function CompanyForm({
  id,
  name,
  logoVersion,
}: {
  id: string;
  name: string;
  logoVersion: number | null;
}) {
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [value, setValue] = useState(name);
  const [version, setVersion] = useState(logoVersion);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ok, setOk] = useState<string | null>(null);

  async function run(fn: () => Promise<void>, done: string) {
    setBusy(true);
    setError(null);
    setOk(null);
    try {
      await fn();
      setOk(done);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const check = async (r: Response) => {
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error((j as { error?: string }).error ?? "Algo deu errado.");
    return j as { version?: number };
  };

  return (
    <section className="space-y-4 rounded-[var(--radius-card)] bg-surface p-4" data-testid="empresa">
      <div>
        <h2 className="text-[15px] font-semibold">Empresa</h2>
        <p className="text-[13px] text-ink-2">Nome e logo aparecem no menu e no ícone do app no celular.</p>
      </div>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          run(async () => {
            await check(
              await fetch("/api/empresa", { method: "POST", body: JSON.stringify({ name: value }) }),
            );
          }, "Nome salvo.");
        }}
      >
        <Input
          value={value}
          onChange={(e) => setValue(e.target.value)}
          maxLength={80}
          required
          aria-label="Nome da empresa"
          className="h-10 flex-1"
        />
        <Button
          size="sm"
          className="h-10"
          disabled={busy || value.trim() === name || value.trim().length < 2}
        >
          Salvar
        </Button>
      </form>
      <div className="flex items-center gap-3">
        <span className="flex size-16 shrink-0 items-center justify-center overflow-hidden rounded-[16px] bg-accent text-white">
          {version ? (
            // biome-ignore lint/performance/noImgElement: logo servido pela API
            <img
              src={`/api/empresa/${id}/logo?v=${version}`}
              alt="Logo da empresa"
              className="size-full bg-white object-contain"
            />
          ) : (
            <Building2 size={28} />
          )}
        </span>
        <div className="flex flex-wrap gap-2">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => fileRef.current?.click()}>
            <ImagePlus size={14} /> {version ? "Trocar logo" : "Enviar logo"}
          </Button>
          {version && (
            <Button
              size="sm"
              variant="plain"
              disabled={busy}
              onClick={() =>
                run(async () => {
                  await check(await fetch("/api/empresa/logo", { method: "DELETE" }));
                  setVersion(null);
                }, "Logo tirado.")
              }
            >
              <Trash2 size={14} /> Tirar
            </Button>
          )}
        </div>
      </div>
      <p className="text-[12px] text-ink-3">
        De preferência quadrado (PNG, JPG ou WebP). A imagem é reduzida automaticamente.
      </p>
      <input
        ref={fileRef}
        type="file"
        accept="image/png,image/jpeg,image/webp"
        className="hidden"
        data-testid="logo-arquivo"
        onChange={(e) => {
          const f = e.target.files?.[0];
          e.target.value = "";
          if (!f) return;
          run(async () => {
            const fd = new FormData();
            fd.set("file", await squareLogo(f), "logo");
            const j = await check(await fetch("/api/empresa/logo", { method: "POST", body: fd }));
            setVersion(j.version ?? Date.now());
          }, "Logo salvo.");
        }}
      />
      {error && <Notice>{error}</Notice>}
      {ok && <Notice tone="ok">{ok}</Notice>}
    </section>
  );
}
