import puppeteer from "puppeteer-core";
export function browser() {
  return puppeteer.launch({
    executablePath: process.env.CHROMIUM,
    headless: true,
    defaultViewport: { width: 1360, height: 900 },
  });
}
export async function open(page) {
  await page.goto(process.env.WEBOS_VIEWER_ORIGIN || "http://127.0.0.1:18481", {
    waitUntil: "networkidle0",
  });
  await page.waitForSelector(".app-menu-button");
}
export async function button(page, label, scope = "") {
  const handle = await page.waitForFunction(
    (selector, label) =>
      [...document.querySelectorAll(selector)].find(
        (b) =>
          b.getClientRects().length &&
          !b.disabled &&
          (b.querySelector(".row-text") || b).textContent.trim() === label,
      ),
    {},
    scope + "button",
    label,
  );
  try {
    await handle.asElement().click();
  } finally {
    await handle.dispose();
  }
}
export async function launch(page, group, name) {
  await page.click(".app-menu-button");
  await button(page, group, ".menu-pane ");
  await button(page, name, ".menu-pane ");
}
export async function files(page) {
  await launch(page, "System Tools", "Files");
  const selector = ".window.focused:has(.webos-files)";
  await page.waitForSelector(selector);
  return page.$eval(selector, async (n) => {
    await n.appView.ready;
    return n.dataset.window;
  });
}
export function file(page, id, action, args) {
  return page.$eval(
    '.window[data-window="' + id + '"]',
    (node, { action, args }) => node.appView.execute(action, args),
    { action, args },
  );
}

export async function register(page) {
  const { randomBytes } = await import("node:crypto");
  const username = "qa" + randomBytes(8).toString("hex"),
    password = randomBytes(24).toString("base64url");
  await page.click("button.account");
  await page.click("[data-account-action=register]");
  await page.type('[aria-label="Username"]', username);
  await page.type('[aria-label="Password"]', password);
  await page.type('[aria-label="Confirm password"]', password);
  await button(page, "Register", ".account-form ");
  await page.waitForFunction(
    () =>
      !document.querySelector(".account-form") &&
      document
        .querySelector("button.account")
        ?.ariaLabel?.startsWith("Session: qa"),
  );
}
