import { expect, type Page, test } from "@playwright/test";
import { openFromMenu } from "./menu";

const MASTER = {
  email: process.env.E2E_MASTER_EMAIL ?? "master@local.test",
  password: process.env.E2E_MASTER_PASSWORD ?? "Master12345",
};
const run = Date.now().toString(36);

async function loginOk(page: Page, email: string, password: string) {
  await page.goto("/login");
  await page.getByLabel("E-mail").fill(email);
  await page.getByLabel("Senha").fill(password);
  await page.getByRole("button", { name: "Entrar" }).click();
  await page.waitForURL((u) => !u.pathname.startsWith("/login"));
}

test("etiquetas: vê o uso, cria, edita, junta repetidas, abre no CRM e apaga", async ({ page }, testInfo) => {
  const tag = `${run}-${testInfo.project.name}`;
  await loginOk(page, MASTER.email, MASTER.password);
  await page.goto("/master");
  await page.getByLabel("Nome da empresa").fill(`Etiquetas ${tag}`);
  await page.getByLabel("Nome do administrador").fill("Admin Etiquetas");
  await page.getByLabel("E-mail do administrador").fill(`adm-etq-${tag}@teste.com`);
  await page.getByRole("button", { name: "Criar empresa" }).click();
  const link = (await page.locator("code").first().textContent()) ?? "";
  await page.getByRole("button", { name: "Sair" }).first().click();
  await page.waitForURL(/\/login/);
  await page.goto(new URL(link).pathname);
  await page.getByLabel("Crie uma senha").fill("Admin12345");
  await page.getByRole("button", { name: "Aceitar e entrar" }).click();
  await page.waitForURL((u) => u.pathname === "/");

  // Três negociações com etiquetas repetidas ("Feirão" e "FEIRAO").
  await page.goto("/crm");
  const tagsBy = [["Feirão", "Lead quente"], ["FEIRAO"], ["Feirão", "FEIRAO"]];
  for (const [i, names] of tagsBy.entries()) {
    const r = await page.request.post("/api/crm/negociacoes", {
      data: { phone: `4899660000${i}`, contactName: `Cliente ${i}` },
    });
    const { id } = (await r.json()) as { id: string };
    const t = await page.request.post(`/api/crm/negociacoes/${id}`, {
      data: { action: "tags", tags: names },
    });
    expect(t.ok()).toBeTruthy();
  }

  await openFromMenu(page, "Etiquetas");
  await expect(page.getByRole("heading", { name: "Etiquetas" })).toBeVisible();
  const rows = page.getByTestId("etiqueta");
  await expect(rows).toHaveCount(3);
  const feirao = rows.filter({ hasText: /^Feirão/ });
  await expect(feirao).toContainText("2 negociações · 2 abertas");

  // Cria uma lista de disparo sem uso.
  await page.getByRole("button", { name: "Nova etiqueta" }).click();
  const form = page.getByTestId("form-etiqueta");
  await form.getByLabel("Nome da etiqueta").fill("Black Friday");
  await form.getByLabel("Tipo").selectOption("dispatch");
  await form.getByRole("button", { name: "Cor #34c759" }).click();
  await form.getByRole("button", { name: "Criar" }).click();
  await expect(page.getByText('"Black Friday" criada.')).toBeVisible();
  await expect(rows.filter({ hasText: "Black Friday" })).toContainText("Lista de disparo");
  await expect(rows.filter({ hasText: "Black Friday" })).toContainText("Nenhuma negociação");

  // Edita o nome.
  await page.getByRole("button", { name: "Editar Lead quente" }).click();
  await page.getByTestId("form-etiqueta").getByLabel("Nome da etiqueta").fill("Quente");
  await page.getByTestId("form-etiqueta").getByRole("button", { name: "Salvar" }).click();
  await expect(rows.filter({ hasText: "Quente" })).toContainText("1 negociação");

  // Busca e filtro por tipo.
  await page.getByLabel("Buscar etiqueta").fill("feir");
  await expect(rows).toHaveCount(2);
  await page.getByLabel("Buscar etiqueta").fill("");
  await page.getByRole("tab", { name: "Listas" }).click();
  await expect(rows).toHaveCount(1);
  await page.getByRole("tab", { name: "Todas" }).click();

  // Junta as duas "Feirão": seleciona e junta (fica a mais usada).
  await page.getByLabel("Selecionar Feirão").check();
  await page.getByLabel("Selecionar FEIRAO").check();
  await page.getByTestId("barra-selecao").getByRole("button", { name: "Juntar" }).click();
  const dialog = page.getByRole("dialog", { name: "Juntar etiquetas" });
  await dialog.getByLabel("Etiqueta que fica").selectOption({ label: "Feirão (2)" });
  await dialog.getByRole("button", { name: "Juntar" }).click();
  await expect(page.getByText('Juntadas em "Feirão".')).toBeVisible();
  await expect(rows).toHaveCount(3);
  await expect(rows.filter({ hasText: /^Feirão/ })).toContainText("3 negociações");

  // Abre as negociações da etiqueta no CRM, já filtradas.
  await page.getByRole("link", { name: "Ver negociações com Feirão" }).click();
  await expect(page).toHaveURL(/etiqueta=/);
  await expect(page.getByTestId("lista-crm").getByTestId("lista-linha")).toHaveCount(3);
  await page.goBack();

  // Apaga as sem uso (Black Friday) e depois a "Quente", com confirmação.
  await page.getByRole("button", { name: "Apagar as sem uso" }).click();
  await page
    .getByRole("dialog", { name: 'Apagar "Black Friday"?' })
    .getByRole("button", { name: "Apagar" })
    .click();
  await expect(page.getByText("1 etiqueta apagada.")).toBeVisible();
  await page.getByRole("button", { name: "Apagar Quente" }).click();
  const del = page.getByRole("dialog", { name: 'Apagar "Quente"?' });
  await expect(del).toContainText("Sai de 1 negociação");
  await del.getByRole("button", { name: "Apagar" }).click();
  await expect(rows).toHaveCount(1);
  await page.screenshot({ path: `test-results/etiquetas-${testInfo.project.name}.png`, fullPage: true });
});
