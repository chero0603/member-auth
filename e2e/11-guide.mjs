// 最後に認証 Worker を止める。localhost の Cookie を別ホストへ送らないことも実ブラウザで確かめる。
import assert from "node:assert/strict";
import { copyFileSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildGuide } from "../scripts/build-guide.mjs";
import { chromium } from "playwright";
import { B, ENV_FILE, PERSIST, restartDev } from "./harness.mjs";
import { step } from "./helpers.mjs";

await step("ログインと回復案内から公開案内へ移り、認証停止中も5ページを直接開ける", async () => {
  const file = join(PERSIST, "guide-links.env");
  const host = "https://guide.example.jp";
  writeFileSync(
    file,
    readFileSync(ENV_FILE, "utf8").replace(
      /^SUPPORT_URL=.*$/m,
      `TERMS_URL=${host}/terms\nPRIVACY_URL=${host}/privacy\nSUPPORT_URL=${host}/support`,
    ),
  );
  await restartDev(file);
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    await page.context().addCookies([{ name: "session", value: "secret-marker", url: B, httpOnly: true }]);
    const sent = [];
    await page.route(host + "/**", async (route) => {
      const request = route.request();
      sent.push([request.url(), await request.allHeaders()]);
      await route.fulfill({ body: "ok" });
    });
    for (const [from, label, path] of [
      ["/", "利用規約", "terms"],
      ["/", "プライバシーポリシー", "privacy"],
      ["/help/recovery", "お問い合わせ", "support"],
    ]) {
      await page.goto(`${B}${from}?code=secret-marker`);
      const href = await page.getByRole("link", { name: label, exact: true }).getAttribute("href");
      assert.equal(href, `${host}/${path}`);
      await page.getByRole("link", { name: label, exact: true }).click();
      await page.waitForURL(href);
    }

    const empty = join(PERSIST, "guide.env");
    writeFileSync(empty, "");
    const config = join(PERSIST, "wrangler.jsonc");
    const output = join(PERSIST, "dist");
    await assert.rejects(buildGuide("guide/example.json", output, false), /承認前/);
    await buildGuide("guide/example.json", output, true);
    copyFileSync("guide/wrangler.jsonc", config);
    await restartDev(empty, config);
    assert.equal((await fetch(`${B}/login/email`)).status, 404);
    const local = B.replace("localhost", "127.0.0.1");
    await page.route("**/*", async (route) => {
      const request = route.request();
      sent.push([request.url(), await request.allHeaders()]);
      if (new URL(request.url()).origin !== local) return route.abort();
      await route.continue();
    });
    const sample = JSON.parse(readFileSync("guide/example.json", "utf8"));
    for (const [path, title] of Object.entries({
      terms: "利用規約",
      privacy: "プライバシーポリシー",
      support: "お問い合わせ",
      faq: "よくある質問",
      status: "障害・メンテナンス情報",
    })) {
      const url = local + "/" + path;
      const response = await page.goto(url);
      assert.equal(response.status(), 200);
      assert.equal(await response.headerValue("set-cookie"), null);
      assert.match(await response.headerValue("content-security-policy"), /default-src 'none'/);
      assert.equal(await response.headerValue("referrer-policy"), "no-referrer");
      assert.equal(await page.locator("aside").count(), 1);
      assert.equal(await page.locator("h1").innerText(), title);
      if (path !== "status") assert.equal(await page.locator("main p").innerText(), sample[path]);
      for (const path of ["faq", "status"]) assert.equal(await page.locator(`nav a[href="/${path}"]`).count(), 1);
      assert.equal(await page.locator("script,form,iframe").count(), 0);
    }
    assert.deepEqual(await page.locator("dt").allTextContents(), ["更新日時", "影響", "次回更新予定"]);
    assert.deepEqual(await page.locator("dd").allTextContents(), [
      sample.status.updated,
      sample.status.impact,
      sample.status.next,
    ]);
    assert.equal(sent.filter(([url]) => url.startsWith(host + "/")).length, 3);
    assert.equal(sent.filter(([url]) => url.startsWith(local + "/") && !url.endsWith(".css")).length, 5);
    await page.setViewportSize({ width: 390, height: 844 });
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth), 390);
    await page.screenshot({ path: join(PERSIST, "status.png"), fullPage: true });
    for (const [url, headers] of sent) {
      assert.equal(headers.cookie, undefined);
      assert.equal(headers.authorization, undefined);
      assert.doesNotMatch(JSON.stringify([url, headers]), /secret-marker/);
    }
  } finally {
    await browser.close();
  }
});
