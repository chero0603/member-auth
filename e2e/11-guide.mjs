// 最後に認証 Worker を止める。localhost の Cookie を別ホストへ送らないことも実ブラウザで確かめる。
import assert from "node:assert/strict";
import { copyFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildGuide } from "../scripts/build-guide.mjs";
import { chromium } from "playwright";
import { B, ENV_FILE, PERSIST, restartDev } from "./harness.mjs";
import { step } from "./helpers.mjs";

await step("公開用の案内は原稿と別ホストの HTTPS URL を検査してから生成する", async () => {
  const file = join(PERSIST, "input.json");
  const output = join(PERSIST, "approved");
  const sample = JSON.parse(readFileSync("guide/example.json", "utf8"));
  const content = {
    approved: true,
    terms: "規約のテスト本文",
    privacy: "個人情報のテスト本文",
    support: "連絡方法のテスト本文",
    faq: "質問のテスト本文",
    status: { updated: "2026-12-20 09:00 JST", impact: "試験中", next: "2026-12-20 10:00 JST" },
  };
  const auth = "https://member.service.jp";
  const guide = "https://help.service.jp";
  function build(input, origin = guide, base = auth) {
    writeFileSync(file, JSON.stringify(input));
    return buildGuide(file, output, false, base, origin);
  }
  await assert.rejects(build({ ...content, approved: false }), /承認前/);
  for (const name of ["terms", "privacy", "support", "faq"]) {
    await assert.rejects(build({ ...content, [name]: " " }));
    await assert.rejects(build({ ...content, [name]: sample[name] }), /見本/);
  }
  for (const name of ["updated", "impact", "next"]) {
    await assert.rejects(build({ ...content, status: { ...content.status, [name]: undefined } }));
    await assert.rejects(build({ ...content, status: { ...content.status, [name]: sample.status[name] } }), /見本/);
  }
  await assert.rejects(build({ ...content, faq: "追記\n" + sample.faq.replace("\n", "\r\n") }), /見本/);
  await assert.rejects(build({ ...content, support: "https://guide.example.com/support" }), /URL/);
  await assert.rejects(build({ ...content, support: "https://guide.example.jp/support" }), /URL/);
  for (const origin of [
    "https://xn--a.jp",
    "https://guide.example.com",
    "https://GUIDE.EXAMPLE.COM/",
    "https://MEMBER.service.jp/",
    "http://other.service.jp",
    "https://user@host.jp",
    "https://host.jp/?code=x",
    "https://host.jp/#x",
    "https://host.jp/help",
    "https://host.jp/../",
    "https://host..jp",
    "https://host.jp:8443",
    "https://127.0.0.1",
  ]) {
    await assert.rejects(build(content, origin), /URL/);
  }
  await assert.rejects(build(content, guide, "http://member.service.jp"), /URL/);
  await assert.rejects(buildGuide(file, output, false), /URL/);
  await assert.rejects(build(content, guide, "https://auth.xn--a.jp"), /URL/);
  assert.equal(existsSync(output), false);
  const idn = await buildGuide(file, undefined, false, auth, "https://xn--r8jz45g.jp");
  assert.equal(idn.faq, "https://xn--r8jz45g.jp/faq");
  const links = await build(content, guide + "/");
  assert.deepEqual(links, {
    TERMS_URL: guide + "/terms",
    PRIVACY_URL: guide + "/privacy",
    SUPPORT_URL: guide + "/support",
    faq: guide + "/faq",
    status: guide + "/status",
  });
  assert.deepEqual(await buildGuide(file, undefined, false, auth, guide), links);
  assert.ok(readFileSync(join(output, "terms.html"), "utf8").includes(content.terms));
});

await step("ログインと回復案内から公開案内へ移り、認証停止中も5ページを直接開ける", async () => {
  const file = join(PERSIST, "guide-links.env");
  const host = "https://guide.example.com";
  const output = join(PERSIST, "dist");
  await assert.rejects(buildGuide("guide/example.json", output, false), /承認前/);
  const links = await buildGuide("guide/example.json", output, true);
  assert.equal(links.faq, host + "/faq");
  assert.equal(links.status, host + "/status");
  writeFileSync(
    file,
    readFileSync(ENV_FILE, "utf8").replace(
      /^SUPPORT_URL=.*$/m,
      `TERMS_URL=${links.TERMS_URL}\nPRIVACY_URL=${links.PRIVACY_URL}\nSUPPORT_URL=${links.SUPPORT_URL}`,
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
