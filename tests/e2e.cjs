// Kiểm thử trọn luồng trên Drive thật bằng Chromium của Playwright.
//   node tests/e2e.cjs file   <link file PDF hoặc video công khai>   [thư mục tiện ích]
//   node tests/e2e.cjs folder <link thư mục công khai>               [thư mục tiện ích]
// Cần: npm install playwright && npx playwright install chromium
const { chromium } = require("playwright");
const fs = require("fs");
const os = require("os");
const path = require("path");

const [, , mode, url, extensionArg] = process.argv;
if (!["file", "folder"].includes(mode) || !url) {
  console.error("Cách dùng: node tests/e2e.cjs file|folder <link Drive công khai> [thư mục tiện ích]");
  process.exit(1);
}
const extension = path.resolve(extensionArg ?? path.join(__dirname, "..", "drive-pdf-extension"));
const TIMEOUT = Number(process.env.TIMEOUT ?? 300000);

const listFiles = (dir) =>
  fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const full = path.join(dir, e.name);
    return e.isDirectory() ? listFiles(full) : [full];
  });

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), "drive-saver-test-"));
  const downloads = path.join(temp, "downloads");
  const profile = path.join(temp, "profile");
  fs.mkdirSync(downloads);
  fs.mkdirSync(path.join(profile, "Default"), { recursive: true });
  fs.writeFileSync(
    path.join(profile, "Default", "Preferences"),
    JSON.stringify({ download: { default_directory: downloads, prompt_for_download: false } })
  );

  const context = await chromium.launchPersistentContext(profile, {
    channel: "chromium",
    headless: true,
    viewport: { width: 1200, height: 800 },
    args: [`--disable-extensions-except=${extension}`, `--load-extension=${extension}`],
  });
  let ok = false;
  try {
    let worker;
    for (let i = 0; i < 100 && !(worker = context.serviceWorkers()[0]); i++) await new Promise((r) => setTimeout(r, 150));
    if (!worker) throw new Error("Service worker của tiện ích không chạy.");

    const page = await context.newPage();
    await page.goto(url, { waitUntil: "commit" });
    await page.waitForTimeout(6000);
    // Playwright tự chặn việc lưu file; trả lại cách lưu bình thường của Chrome.
    await (await context.newCDPSession(page)).send("Browser.setDownloadBehavior", { behavior: "default" });
    // Playwright không bấm được biểu tượng tiện ích nên phát thẳng sự kiện đó.
    const clickIcon = () =>
      worker.evaluate(async () => {
        const [tab] = await chrome.tabs.query({ active: true });
        chrome.action.onClicked.dispatch(tab);
      });

    if (mode === "file") {
      await clickIcon();
      await page.locator("#drive-saver button.main", { hasText: "Đóng" }).waitFor({ timeout: TIMEOUT });
      console.log((await page.locator("#drive-saver .box").innerText()).replace(/\n+/g, " | "));
      ok = (await page.locator("#drive-saver .error").count()) === 0;
    } else {
      const opened = context.waitForEvent("page", { timeout: 60000 });
      await clickIcon();
      const batch = await opened;
      await batch.waitForSelector("#files li");
      console.log(await batch.locator("#summary").innerText());
      await batch.click("#start");
      await batch.locator("#stop").waitFor({ state: "visible" });
      await batch.locator("#start").waitFor({ state: "visible", timeout: TIMEOUT });
      for (const text of await batch.locator("#files label").allInnerTexts()) console.log(" -", text.replace(/\n/g, " | "));
      console.log(await batch.locator("#summary").innerText());
      ok = (await batch.locator("#files .done").count()) === (await batch.locator("#files li").count());
    }
    const saved = listFiles(downloads);
    for (const file of saved) console.log(path.relative(downloads, file), fs.statSync(file).size, "byte");
    ok &&= saved.length > 0;
  } finally {
    await Promise.race([context.close(), new Promise((r) => setTimeout(r, 5000))]);
    try {
      fs.rmSync(temp, { recursive: true, force: true, maxRetries: 10, retryDelay: 500 });
    } catch {
      console.warn("Chưa xóa được thư mục tạm, hãy xóa tay:", temp);
    }
  }
  console.log(ok ? "ĐẠT" : "KHÔNG ĐẠT");
  process.exit(ok ? 0 : 1);
}

main().catch((error) => {
  console.error(error.message);
  process.exit(1);
});
