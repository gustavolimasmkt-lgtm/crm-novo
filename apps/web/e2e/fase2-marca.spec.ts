import { expect, type Page, test } from "@playwright/test";
import { openFromMenu } from "./menu";

const MASTER = {
  email: process.env.E2E_MASTER_EMAIL ?? "master@local.test",
  password: process.env.E2E_MASTER_PASSWORD ?? "Master12345",
};
const run = Date.now().toString(36);
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFBQIAX8jx0gAAAABJRU5ErkJggg==",
  "base64",
);

async function loginOk(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test("empresa: muda nome e logo; aparência clara, escura e automática", async ({ page }, testInfo) => {
  const tag = `${run}-${testInfo.project.name}`;
  await loginOk(page, MASTER.email, MASTER.password);
  await page.goto("/master");
  await page.getByLabel("Nome da empresa").fill(`Marca ${tag}`);
  await page.getByLabel("Nome do administrador").fill("Admin Marca");
  await page.getByLabel("E-mail do administrador").fill(`adm-marca-${tag}@teste.com`);
  await page.getByRole("button", { name: "Criar empresa" }).click();
  const link = (await page.locator("code").first().textContent()) ?? "";
  await page.getByRole("button", { name: "Sair" }).first().click();
  await page.waitForURL(/\/login/);
  await page.goto(new URL(link).pathname);
  await page.getByLabel("Crie uma senha").fill("Admin12345");
  await page.getByRole("button", { name: "Aceitar e entrar" }).click();
  await page.waitForURL((u) => u.pathname === "/");

  await openFromMenu(page, "Conta");
  const empresa = page.getByTestId("empresa");
  await empresa.getByLabel("Nome da empresa").fill(`VitóriaMotors ${tag}`);
  await empresa.getByRole("button", { name: "Salvar" }).click();
  await expect(empresa.getByText("Nome salvo.")).toBeVisible();
  await expect(page.getByRole("button", { name: `VitóriaMotors ${tag}` }).first()).toBeVisible();

  await empresa
    .getByTestId("logo-arquivo")
    .setInputFiles({ name: "logo.png", mimeType: "image/png", buffer: PNG });
  await expect(empresa.getByText("Logo salvo.")).toBeVisible();
  await expect(empresa.getByRole("img", { name: "Logo da empresa" })).toBeVisible();
  // Menu e ícone do app usam o logo.
  await expect(page.locator('img[src*="/api/empresa/"]:visible').first()).toBeVisible();
  await page.reload();
  await expect(page.locator('link[rel="apple-touch-icon"]')).toHaveAttribute(
    "href",
    /\/api\/empresa\/.+\/logo/,
  );
  const logoSrc = await page.locator('img[src*="/api/empresa/"]:visible').first().getAttribute("src");
  const r = await page.request.get(logoSrc ?? "");
  expect(r.headers()["content-type"]).toMatch(/image\//);

  // Aparência: escolhe Escuro, continua depois de recarregar; Claro; Automático.
  const cor = page.getByTestId("modo-cor");
  const bg = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  await cor.getByRole("button", { name: "Escuro" }).click();
  await expect(page.locator("html")).toHaveClass(/dark/);
  expect(await bg()).toBe("rgb(0, 0, 0)");
  await page.reload();
  await expect(page.locator("html")).toHaveClass(/dark/);
  await expect(page.getByTestId("modo-cor").getByRole("button", { name: "Escuro" })).toHaveAttribute(
    "aria-pressed",
    "true",
  );
  await page.screenshot({ path: `test-results/marca-escuro-${testInfo.project.name}.png` });
  await page.getByTestId("modo-cor").getByRole("button", { name: "Claro" }).click();
  await expect(page.locator("html")).toHaveClass(/light/);
  expect(await bg()).toBe("rgb(245, 245, 247)");
  await page.getByTestId("modo-cor").getByRole("button", { name: "Automático" }).click();
  await expect(page.locator("html")).not.toHaveClass(/light|dark/);
});
