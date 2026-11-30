import { can, connectionAlerts, listMyOrganizations } from "@crm/core";
import { getDb } from "@crm/db";
import type { Metadata } from "next";
import { ConnectionBanner } from "@/components/connection-banner";
import { Notifier } from "@/components/notifier";
import { Shell } from "@/components/shell";
import { currentSession, requireOrg } from "@/lib/session";

export const dynamic = "force-dynamic";

const logoUrl = (id: string, v: number) => `/api/empresa/${id}/logo?v=${v}`;

/** Com logo, o ícone da aba e o do app no celular viram o logo da empresa; o nome do app, o da empresa. */
export async function generateMetadata(): Promise<Metadata> {
  const org = (await currentSession())?.organization;
  if (!org) return {};
  return {
    appleWebApp: { capable: true, title: org.name, statusBarStyle: "default" },
    ...(org.logoVersion
      ? {
          icons: {
            icon: [{ url: logoUrl(org.id, org.logoVersion) }],
            apple: [{ url: logoUrl(org.id, org.logoVersion), sizes: "180x180" }],
          },
        }
      : {}),
  };
}

export default async function AppLayout({ children }: { children: React.ReactNode }) {
  const ctx = await requireOrg();
  const [orgs, alerts] = await Promise.all([
    listMyOrganizations(getDb(), ctx.user.id, ctx.user.isMaster),
    connectionAlerts(getDb(), ctx.organization.id),
  ]);
  return (
    <Shell
      user={ctx.user}
      org={{
        id: ctx.organization.id,
        name: ctx.organization.name,
        logoVersion: ctx.organization.logoVersion,
      }}
      orgs={orgs
        .filter((o) => o.status === "active")
        .map((o) => ({
          id: o.id,
          name: o.name,
          logoVersion: o.logoUpdatedAt ? o.logoUpdatedAt.getTime() : null,
        }))}
      canSeeTeam={can(ctx.actor, "members.view")}
      canManageConnections={can(ctx.actor, "connections.manage")}
      canConfigure={can(ctx.actor, "settings.manage")}
    >
      <ConnectionBanner initial={alerts} canManage={can(ctx.actor, "connections.manage")} />
      <Notifier />
      {children}
    </Shell>
  );
}
