/** Modo de cor escolhido em Conta. Gravado num cookie do navegador (cada aparelho escolhe o seu). */
export type Theme = "auto" | "claro" | "escuro";
export const THEME_COOKIE = "crm-tema";

export function parseTheme(v: string | undefined | null): Theme {
  return v === "claro" || v === "escuro" ? v : "auto";
}

/** Classe no <html>: light desliga o escuro automático; dark força o escuro. */
export function themeClass(t: Theme) {
  return t === "claro" ? "light" : t === "escuro" ? "dark" : undefined;
}
