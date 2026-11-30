import type { Metadata, Viewport } from "next";
import { cookies } from "next/headers";
import "./globals.css";
import { RegisterSW } from "@/components/register-sw";
import { parseTheme, THEME_COOKIE, themeClass } from "@/lib/theme";

const appName = process.env.APP_NAME ?? "CRM";

export const metadata: Metadata = {
  title: { default: appName, template: `%s · ${appName}` },
  description: "CRM com WhatsApp e Agente de IA",
  appleWebApp: { capable: true, title: appName, statusBarStyle: "default" },
  icons: {
    icon: [{ url: "/icons/favicon-64.png", type: "image/png" }],
    apple: [{ url: "/icons/apple-touch-icon.png", sizes: "180x180" }],
  },
};

export async function generateViewport(): Promise<Viewport> {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return {
    width: "device-width",
    initialScale: 1,
    viewportFit: "cover",
    // Android: o teclado encolhe a tela em vez de cobrir a caixa de mensagem.
    interactiveWidget: "resizes-content",
    // Cor da barra do celular acompanha o modo escolhido.
    themeColor:
      theme === "claro"
        ? "#f5f5f7"
        : theme === "escuro"
          ? "#000000"
          : [
              { media: "(prefers-color-scheme: light)", color: "#f5f5f7" },
              { media: "(prefers-color-scheme: dark)", color: "#000000" },
            ],
  };
}

export default async function RootLayout({ children }: { children: React.ReactNode }) {
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  return (
    <html lang="pt-BR" className={themeClass(theme)}>
      <body className="min-h-dvh">
        {children}
        <RegisterSW />
      </body>
    </html>
  );
}
