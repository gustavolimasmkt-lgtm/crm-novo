import { getOrganizationLogo } from "@crm/core";
import { getDb } from "@crm/db";

export const dynamic = "force-dynamic";

/**
 * Logo da empresa. Público de propósito: é a marca que aparece no ícone do app, e o celular busca o
 * ícone sem login. A URL leva ?v= (versão), então pode ficar em cache por muito tempo.
 */
export async function GET(_req: Request, { params }: { params: Promise<{ id: string }> }) {
  const logo = await getOrganizationLogo(getDb(), (await params).id);
  if (!logo) return new Response("Sem logo", { status: 404 });
  return new Response(new Uint8Array(logo.data), {
    headers: {
      "content-type": logo.mime,
      "cache-control": "public, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
    },
  });
}
