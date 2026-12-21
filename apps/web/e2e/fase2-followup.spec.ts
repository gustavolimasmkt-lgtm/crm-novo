import { expect, type Page, test } from "@playwright/test";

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

test("follow up no card (diário e dia marcado), filtro de hoje e motivo da perda", async ({
  page,
}, testInfo) => {
  const mobile = testInfo.project.name === "mobile";
  const tag = `${run}-${testInfo.project.name}`;
  await loginOk(page, MASTER.email, MASTER.password);
  await page.goto("/master");
  await page.getByLabel("Nome da empresa").fill(`Follow ${tag}`);
  await page.getByLabel("Nome do administrador").fill("Admin Follow");
  await page.getByLabel("E-mail do administrador").fill(`adm-fu-${tag}@teste.com`);
  await page.getByRole("button", { name: "Criar empresa" }).click();
  const link = (await page.locator("code").first().textContent()) ?? "";
  await page.getByRole("button", { name: "Sair" }).first().click();
  await page.waitForURL(/\/login/);
  await page.goto(new URL(link).pathname);
  await page.getByLabel("Crie uma senha").fill("Admin12345");
  await page.getByRole("button", { name: "Aceitar e entrar" }).click();
  await page.waitForURL((u) => u.pathname === "/");

  await page.goto("/crm");
  for (const [i, nome] of ["Ana", "Beto"].entries()) {
    const r = await page.request.post("/api/crm/negociacoes", {
      data: { phone: `4899550000${i}`, contactName: nome, title: nome },
    });
    expect(r.ok()).toBeTruthy();
  }
  await page.reload();
  const card = (nome: string) => page.getByTestId("deal-card").filter({ hasText: nome });
  const panel = page.getByRole("dialog", { name: "Negociação" });
  const close = () => panel.getByRole("button", { name: "Fechar" }).last().click();

  // Sem a extensão do simulador, o botão não aparece.
  await card("Ana").click();
  await expect(panel.getByText("(48) 99550-0000")).toBeVisible();
  await expect(panel.getByTestId("simular-financiamento")).toHaveCount(0);
  await close();
  // Com a extensão (ela marca a página), o botão manda a ficha para o simulador.
  await page.evaluate(() => {
    document.documentElement.dataset.simuladorVitoria = "teste";
    const w = window as unknown as { __ficha?: unknown };
    window.addEventListener("message", (e) => {
      if ((e.data as { origem?: string })?.origem === "crm-vitoria") w.__ficha = e.data;
    });
  });
  await card("Ana").click();
  await panel.getByTestId("simular-financiamento").click();
  await expect
    .poll(() => page.evaluate(() => (window as unknown as { __ficha?: unknown }).__ficha))
    .toMatchObject({ tipo: "simular", ficha: { nome: "Ana", celular: "(48) 99550-0000" } });
  await close();

  // Ana: follow up diário.
  await card("Ana").click();
  const fu = panel.getByTestId("painel-follow-up");
  await fu.getByRole("tab", { name: "Diário" }).click();
  await expect(fu.getByTestId("follow-up")).toHaveText("Follow up diário");
  await close();
  await expect(card("Ana").getByTestId("follow-up")).toHaveText("Follow up diário");

  // Beto: dia marcado, amanhã.
  await card("Beto").click();
  await fu.getByRole("tab", { name: "Dia marcado" }).click();
  await fu.getByRole("button", { name: "Amanhã" }).click();
  await expect(fu.getByTestId("follow-up")).toHaveText("Follow up amanhã");
  await expect(panel.getByText("Follow up para")).toBeVisible();
  await close();
  await expect(card("Beto").getByTestId("follow-up")).toHaveText("Follow up amanhã");

  // Filtro: só quem tem follow up hoje (diário entra; amanhã não).
  await page.getByLabel("Follow up").selectOption("hoje");
  await expect(page.getByTestId("deal-card")).toHaveCount(1);
  await expect(card("Ana")).toBeVisible();
  await page.getByLabel("Follow up").selectOption("");
  await expect(page.getByTestId("deal-card")).toHaveCount(2);

  // Perdeu o Beto: pede o motivo e tira o follow up.
  const perdido = page.getByRole("region", { name: "Etapa Perdido" });
  if (mobile) {
    await card("Beto").click();
    await panel.getByLabel("Etapa", { exact: true }).selectOption({ label: "Perdido" });
    await panel.getByTestId("painel-motivo-perda").getByRole("button", { name: "Achou caro" }).click();
    await expect(panel.getByTestId("painel-motivo-perda")).toContainText("Motivo da perda: Achou caro");
    await close();
  } else {
    // A coluna Perdido fica fora da tela: simula o arrastar (pegar o card e soltar na coluna).
    const dataTransfer = await page.evaluateHandle(() => new DataTransfer());
    await card("Beto").dispatchEvent("dragstart", { dataTransfer });
    await perdido.dispatchEvent("drop", { dataTransfer });
    const ask = page.getByRole("dialog", { name: "Motivo da perda" });
    await ask.getByLabel("Outro motivo da perda").fill("Vai esperar o 13º");
    await ask.getByRole("button", { name: "Usar" }).click();
  }
  const motivo = mobile ? "Achou caro" : "Vai esperar o 13º";
  await expect(perdido.getByTestId("deal-card").filter({ hasText: "Beto" })).toContainText(motivo);
  await expect(perdido.getByTestId("follow-up")).toHaveCount(0);

  await page.screenshot({ path: `test-results/followup-quadro-${testInfo.project.name}.png` });
  // Na lista também aparece.
  await page.getByRole("tab", { name: "Lista" }).click();
  await expect(page.getByTestId("lista-linha").filter({ hasText: "Beto" })).toContainText(motivo);
  await expect(
    page.getByTestId("lista-linha").filter({ hasText: "Ana" }).getByTestId("follow-up"),
  ).toHaveText("Follow up diário");
  await page.screenshot({ path: `test-results/followup-${testInfo.project.name}.png`, fullPage: true });

  // Quadro: seleciona várias e move de uma vez (para Perdido, com motivo).
  await page.getByRole("tab", { name: "Quadro" }).click();
  await page.getByRole("button", { name: "Selecionar várias" }).click();
  await card("Ana").click(); // no modo seleção o toque marca, não abre
  await expect(panel).toHaveCount(0);
  await expect(card("Ana")).toHaveAttribute("aria-pressed", "true");
  const barra = page.getByTestId("acoes-massa");
  await expect(barra).toContainText("1 selecionada");
  await page.screenshot({ path: `test-results/selecao-${testInfo.project.name}.png` });
  await barra.getByLabel("Ação em massa").selectOption("move");
  await barra.getByLabel("Etapa de destino").selectOption({ label: "Perdido" });
  await barra.getByLabel("Motivo da perda").selectOption("Sem crédito aprovado");
  await barra.getByRole("button", { name: "Aplicar" }).click();
  await expect(page.getByText("Movidas: 1 de 1.")).toBeVisible();
  await expect(perdido.getByTestId("deal-card").filter({ hasText: "Ana" })).toContainText(
    "Sem crédito aprovado",
  );

  // Motivo da perda em massa: marca a coluna Perdido inteira e troca o motivo.
  await page.getByLabel("Selecionar todas de Perdido").check();
  await expect(barra).toContainText("2 selecionadas");
  await barra.getByLabel("Ação em massa").selectOption("lost_reason");
  await barra.getByLabel("Motivo da perda em massa").selectOption("Carro já vendido");
  await barra.getByRole("button", { name: "Aplicar" }).click();
  await expect(page.getByText("Motivo da perda: 2 de 2.")).toBeVisible();
  await expect(perdido.getByTestId("motivo-perda")).toHaveText(["Carro já vendido", "Carro já vendido"]);
  await page.getByRole("button", { name: "Parar de selecionar" }).click();
  await expect(page.getByTestId("acoes-massa")).toHaveCount(0);
});
