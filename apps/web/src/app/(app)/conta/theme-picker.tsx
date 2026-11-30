"use client";

import { Monitor, Moon, Sun } from "lucide-react";
import { useState } from "react";
import { cx } from "@/components/ui";
import { THEME_COOKIE, type Theme, themeClass } from "@/lib/theme";

/** Modo de cor deste aparelho: segue o sistema, claro ou escuro. Muda na hora, sem recarregar. */
export function ThemePicker({ initial }: { initial: Theme }) {
  const [theme, setTheme] = useState<Theme>(initial);
  function pick(t: Theme) {
    setTheme(t);
    // biome-ignore lint/suspicious/noDocumentCookie: a Cookie Store API ainda não existe no Safari do iPhone
    document.cookie = `${THEME_COOKIE}=${t}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax`;
    const html = document.documentElement;
    html.classList.remove("light", "dark");
    const c = themeClass(t);
    if (c) html.classList.add(c);
    // Barra do celular acompanha.
    const dark = t === "escuro" || (t === "auto" && matchMedia("(prefers-color-scheme: dark)").matches);
    for (const m of document.querySelectorAll('meta[name="theme-color"]'))
      m.setAttribute("content", dark ? "#000000" : "#f5f5f7");
  }
  const opts: [Theme, string, React.ReactNode][] = [
    ["auto", "Automático", <Monitor key="a" size={16} />],
    ["claro", "Claro", <Sun key="c" size={16} />],
    ["escuro", "Escuro", <Moon key="e" size={16} />],
  ];
  return (
    <section className="rounded-[var(--radius-card)] bg-surface p-4" data-testid="modo-cor">
      <h2 className="mb-1 text-[15px] font-semibold">Aparência</h2>
      <p className="mb-3 text-[13px] text-ink-2">
        Automático segue o modo claro ou escuro do celular ou computador. Vale só neste aparelho.
      </p>
      <div
        className="flex rounded-full bg-fill p-0.5 text-[14px] font-medium"
        role="radiogroup"
        aria-label="Aparência"
      >
        {opts.map(([t, label, icon]) => (
          <button
            key={t}
            type="button"
            aria-pressed={theme === t}
            onClick={() => pick(t)}
            className={cx(
              "flex flex-1 items-center justify-center gap-1.5 rounded-full px-3 py-2",
              theme === t ? "bg-surface shadow-sm" : "text-ink-2",
            )}
          >
            {icon}
            {label}
          </button>
        ))}
      </div>
    </section>
  );
}
