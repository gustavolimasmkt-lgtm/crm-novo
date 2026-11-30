import { organizations } from "@crm/db";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it } from "vitest";
import {
  acceptInvitation,
  createInvitation,
  createOrganization,
  getOrganizationLogo,
  getSession,
  login,
  removeOrganizationLogo,
  renameOrganization,
  setOrganizationLogo,
} from "../src/index.js";
import { createMaster, db, resetDb } from "./helpers.js";

beforeEach(resetDb);

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

async function setup() {
  const master = await createMaster();
  const { organization: org, invite } = await createOrganization(
    db,
    { isMaster: true, role: null, userId: master.id },
    { name: "GreenCar Gu", adminEmail: "admin@marca.com", adminName: "Admin" },
  );
  const a = await acceptInvitation(db, { token: invite.token, name: "Admin", password: "admin1234" });
  const admin = { isMaster: false, role: "admin" as const, userId: a.userId };
  const inv = await createInvitation(db, admin, org.id, { email: "g@marca.com", role: "manager" });
  const g = await acceptInvitation(db, { token: inv.token, name: "Gestor", password: "senha1234" });
  const manager = { isMaster: false, role: "manager" as const, userId: g.userId };
  return { org, admin, manager };
}

describe("nome e logo da empresa", () => {
  it("administrador renomeia e troca o logo; aparece na sessão; gestor não pode", async () => {
    const { org, admin, manager } = await setup();
    await expect(renameOrganization(db, manager, org.id, "Outra")).rejects.toThrow(/administrador/);
    await expect(renameOrganization(db, admin, org.id, " x ")).rejects.toThrow(/nome/);
    await renameOrganization(db, admin, org.id, "  VitóriaMotors   Criciúma ");
    const row = await db.query.organizations.findFirst({ where: eq(organizations.id, org.id) });
    expect(row).toMatchObject({ name: "VitóriaMotors Criciúma", slug: "greencar-gu" });

    await expect(setOrganizationLogo(db, admin, org.id, Buffer.from("<svg/>"))).rejects.toThrow(/PNG, JPG/);
    await expect(setOrganizationLogo(db, manager, org.id, PNG)).rejects.toThrow(/administrador/);
    const v = await setOrganizationLogo(db, admin, org.id, PNG);
    expect((await getOrganizationLogo(db, org.id))?.mime).toBe("image/png");

    const { token } = await login(db, { email: "admin@marca.com", password: "admin1234" });
    const s = await getSession(db, token);
    expect(s?.organization).toMatchObject({ name: "VitóriaMotors Criciúma", logoVersion: v });

    await removeOrganizationLogo(db, admin, org.id);
    expect(await getOrganizationLogo(db, org.id)).toBeNull();
    expect((await getSession(db, token))?.organization?.logoVersion).toBeNull();
    expect(await getOrganizationLogo(db, "nao-e-uuid")).toBeNull();
  });
});
