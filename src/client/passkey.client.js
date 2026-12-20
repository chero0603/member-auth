// パスキー（WebAuthn）の登録とログイン。/assets/passkey.js として配信する。
// パスキーはブラウザの JavaScript API でしか使えないため、この1ファイルだけ読み込みを許可している。
(() => {
  "use strict";
  const supported = typeof window.PublicKeyCredential === "function" && !!navigator.credentials;

  const b64urlToBuf = (s) => {
    const pad = "=".repeat((4 - (s.length % 4)) % 4);
    const bin = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(bin, (c) => c.charCodeAt(0)).buffer;
  };
  const bufToB64url = (buf) => {
    let bin = "";
    for (const b of new Uint8Array(buf)) bin += String.fromCharCode(b);
    return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  };

  // サービス管理者・事業者スタッフの画面は、会員と別の API を使う（data-api）
  const base = document.querySelector("[data-passkey][data-api]")?.dataset.api || "/api/auth";

  async function api(path, body) {
    const res = await fetch(base + path, {
      method: body ? "POST" : "GET",
      credentials: "same-origin",
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = new Error((data && (data.code || data.message)) || String(res.status));
      err.status = res.status;
      err.code = data && data.code;
      throw err;
    }
    return data;
  }

  async function register(name) {
    const opts = await api("/passkey/generate-register-options?name=" + encodeURIComponent(name));
    const publicKey = {
      ...opts,
      challenge: b64urlToBuf(opts.challenge),
      user: { ...opts.user, id: b64urlToBuf(opts.user.id) },
      excludeCredentials: (opts.excludeCredentials || []).map((c) => ({ ...c, id: b64urlToBuf(c.id) })),
    };
    const cred = await navigator.credentials.create({ publicKey });
    const r = cred.response;
    const response = {
      id: cred.id,
      rawId: bufToB64url(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults(),
      response: {
        clientDataJSON: bufToB64url(r.clientDataJSON),
        attestationObject: bufToB64url(r.attestationObject),
        transports: typeof r.getTransports === "function" ? r.getTransports() : [],
      },
    };
    await api("/passkey/verify-registration", { response, name });
  }

  async function authenticate() {
    const opts = await api("/passkey/generate-authenticate-options");
    const publicKey = {
      ...opts,
      challenge: b64urlToBuf(opts.challenge),
      allowCredentials: (opts.allowCredentials || []).map((c) => ({ ...c, id: b64urlToBuf(c.id) })),
    };
    const cred = await navigator.credentials.get({ publicKey });
    const r = cred.response;
    const response = {
      id: cred.id,
      rawId: bufToB64url(cred.rawId),
      type: cred.type,
      authenticatorAttachment: cred.authenticatorAttachment || undefined,
      clientExtensionResults: cred.getClientExtensionResults(),
      response: {
        clientDataJSON: bufToB64url(r.clientDataJSON),
        authenticatorData: bufToB64url(r.authenticatorData),
        signature: bufToB64url(r.signature),
        userHandle: r.userHandle ? bufToB64url(r.userHandle) : undefined,
      },
    };
    await api("/passkey/verify-authentication", { response });
  }

  function message(err, mode, failed) {
    if (err && err.name === "NotAllowedError") return "キャンセルされました。もう一度お試しください。";
    if (err && err.name === "InvalidStateError") return "この端末には、すでにパスキーが保存されています。";
    if (err && err.status === 429) return "操作が多すぎます。しばらく待ってからお試しください。";
    // サービス管理者の画面は、ログイン方法が会員と違うので、画面が案内を渡す（data-failed）
    if (failed) return failed;
    if (err && err.code === "SESSION_NOT_FRESH")
      return "時間がたったため、もう一度本人確認が必要です。マイページからやり直してください。";
    if (mode === "register") return "保存できませんでした。もう一度お試しください。";
    return "このパスキーではログインできませんでした。ほかの方法でログインしてください。";
  }

  for (const box of document.querySelectorAll("[data-passkey]")) {
    const mode = box.dataset.passkey;
    const button = box.querySelector("button");
    const status = box.querySelector(".passkey-status");
    if (!supported) {
      const note = box.querySelector(".passkey-unsupported");
      if (note) note.hidden = false;
      continue;
    }
    box.hidden = false;
    button.hidden = false;
    const run = async () => {
      button.disabled = true;
      status.hidden = true;
      try {
        if (mode === "register") await register(box.dataset.name || "パスキー");
        else await authenticate();
        location.assign(box.dataset.next || "/mypage");
      } catch (err) {
        // 利用を停止した会員は、ほかのログイン方法と同じ案内（ログイン画面）へ
        if (err && err.code === "BANNED_USER") return location.assign("/?error=BANNED_USER");
        status.textContent = message(err, mode, box.dataset.failed);
        status.hidden = false;
        button.disabled = false;
      }
    };
    // 失敗は run の中で画面に出すので、ここでは待たない
    button.addEventListener("click", () => void run());
  }
})();
