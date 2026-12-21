import { getDb, users } from "@crm/db";
import { eq } from "drizzle-orm";
import { cookies } from "next/headers";
import { PageHeader } from "@/components/ui";
import { requireOrg } from "@/lib/session";
import { parseTheme, THEME_COOKIE } from "@/lib/theme";
import { CompanyForm } from "./company-form";
import { InstallApp } from "./install-app";
import { NoticePrefsForm } from "./notice-prefs";
import { PasswordForm } from "./password-form";
import { PhoneForm } from "./phone-form";
import { PushAlerts } from "./push-alerts";
import { ThemePicker } from "./theme-picker";

export const metadata = { title: "Conta" };
export const dynamic = "force-dynamic";

export default async function AccountPage() {
  const ctx = await requireOrg();
  const me = await getDb().query.users.findFirst({ where: eq(users.id, ctx.user.id) });
  const theme = parseTheme((await cookies()).get(THEME_COOKIE)?.value);
  const isAdmin = ctx.user.isMaster || ctx.role === "admin";
  return (
    <>
      <PageHeader title="Conta" subtitle={ctx.user.email} />
      <div className="max-w-[440px] space-y-6">
        {isAdmin && (
          <CompanyForm
            id={ctx.organization.id}
            name={ctx.organization.name}
            logoVersion={ctx.organization.logoVersion}
          />
        )}
        <ThemePicker initial={theme} />
        <InstallApp />
        {(isAdmin || ctx.role === "manager") && <PushAlerts />}
        <PhoneForm phone={me?.phone ?? null} />
        <NoticePrefsForm />
        <PasswordForm />
      </div>
    </>
  );
}
