import { can, listTagsWithUsage } from "@crm/core";
import { getDb } from "@crm/db";
import { Notice } from "@/components/ui";
import { requireOrg } from "@/lib/session";
import { TagsManager } from "./tags-manager";

export const metadata = { title: "Etiquetas" };
export const dynamic = "force-dynamic";

export default async function TagsPage() {
  const ctx = await requireOrg();
  if (!can(ctx.actor, "settings.manage"))
    return <Notice>Só administradores e gestores organizam as etiquetas.</Notice>;
  const list = await listTagsWithUsage(getDb(), ctx.organization.id);
  return <TagsManager initial={JSON.parse(JSON.stringify(list))} />;
}
