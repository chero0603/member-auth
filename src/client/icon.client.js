// アイコンの切り抜き（/assets/icon.js。先に読み込む /assets/icon-rules.js の規則を使う）。
// 選んだ画像を丸い枠の中に出し、ドラッグ・矢印キーで位置を、つまみ・＋−キーで大きさを決める。仕上がりを小さく見せ、
// 送るときに枠の中を正方形の PNG に描いて、選んだファイルと差し替える（EXIF は描き直すときに落ちる）。
// サーバーは受け取った画像を必ず確かめ、512×512 の WebP に作り直す（src/domain/icon.ts）。JavaScript が無いときや、
// ファイルを差し替えられないブラウザーでは、選んだ画像をそのまま送り、サーバーが中央を正方形に切り抜く
// 画面の作りは src/http/views/public-profile.ts（data-icon-form・data-cropper）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const rules = globalThis.memberAuthIcon;
  const form = document.querySelector("[data-icon-form]");
  const input = form?.querySelector("input[type=file]");
  const cropper = form?.querySelector("[data-cropper]");
  const area = cropper?.querySelector("canvas.crop-area");
  const preview = cropper?.querySelector("canvas.crop-preview");
  const zoom = cropper?.querySelector("input[type=range]");
  const error = input && document.getElementById(`${input.id}-error`);

  if (form && input && cropper && area && preview && zoom && error) {
    /** 枠（area）の内側の大きさ。送る画像もこの大きさで描く */
    const SIZE = area.width;
    /** 選んだ画像と、枠の中での位置（左上）・倍率。画像を選ぶまでは null */
    let state = null;
    /** 選んだ画像を読み込んでいるあいだの Promise。そのあいだは送らない（仕上がりを見ないまま登録しないように） */
    let loading = null;

    const show = (message) => {
      error.textContent = message ?? "";
      error.hidden = !message;
      if (message) input.setAttribute("aria-invalid", "true");
      else input.removeAttribute("aria-invalid");
      input.closest(".field")?.classList.toggle("field-invalid", Boolean(message));
    };

    /** 画像が枠からはみ出さない（枠に隙間ができない）よう、位置を戻す */
    const clamp = () => {
      const { image, scale } = state;
      state.x = Math.min(0, Math.max(SIZE - image.width * scale, state.x));
      state.y = Math.min(0, Math.max(SIZE - image.height * scale, state.y));
    };

    /** 枠の中を ctx に描く（size 四方） */
    const drawCrop = (ctx, size) => {
      const { image, scale, x, y } = state;
      const k = size / SIZE;
      ctx.clearRect(0, 0, size, size);
      ctx.drawImage(image, x * k, y * k, image.width * scale * k, image.height * scale * k);
    };

    const draw = () => {
      const ctx = area.getContext("2d");
      drawCrop(ctx, SIZE);
      // 丸い枠の外を暗くする（ほかの会員には丸く見えるため）
      ctx.fillStyle = "rgba(0, 0, 0, 0.55)";
      ctx.beginPath();
      ctx.rect(0, 0, SIZE, SIZE);
      ctx.arc(SIZE / 2, SIZE / 2, SIZE / 2, 0, Math.PI * 2);
      ctx.fill("evenodd");
      const p = preview.getContext("2d");
      p.save();
      p.beginPath();
      p.arc(preview.width / 2, preview.height / 2, preview.width / 2, 0, Math.PI * 2);
      p.clip();
      drawCrop(p, preview.width);
      p.restore();
    };

    /** 倍率を変える（枠の中心に見えている点は動かさない） */
    const setZoom = (value) => {
      const z = Math.min(Number(zoom.max), Math.max(Number(zoom.min), value));
      const next = state.base * z;
      const cx = (SIZE / 2 - state.x) / state.scale;
      const cy = (SIZE / 2 - state.y) / state.scale;
      state.scale = next;
      state.x = SIZE / 2 - cx * next;
      state.y = SIZE / 2 - cy * next;
      zoom.value = String(z);
      clamp();
      draw();
    };

    const move = (dx, dy) => {
      state.x += dx;
      state.y += dy;
      clamp();
      draw();
    };

    const reset = () => {
      state = null;
      cropper.hidden = true;
    };

    input.closest(".photo").classList.add("enhanced");
    const nameInput = form.querySelector("#username");
    const count = form.querySelector("[data-count]");
    const remove = form.querySelector("[name=removeIcon]");
    const save = form.querySelector("button[type=submit]");
    const segmenter = typeof Intl.Segmenter === "function" ? new Intl.Segmenter("ja") : null;
    const clear = form.querySelector(".clear-choice");
    clear.addEventListener("click", () => {
      input.value = "";
      input.dispatchEvent(new Event("change", { bubbles: true }));
      input.focus();
    });
    const refresh = () => {
      clear.hidden = !input.files?.length;
      if (segmenter) {
        count.hidden = false;
        count.textContent = String([...segmenter.segment(nameInput.value)].length) + " / 30";
      }
      if (form.hasAttribute("data-current"))
        save.disabled = nameInput.value === form.dataset.current && !input.files?.length && !remove?.checked;
    };
    form.addEventListener("input", refresh);
    form.addEventListener("change", refresh);
    refresh();
    const details = form.closest("details");
    details?.querySelector("summary").addEventListener("click", (e) => {
      if (e.target.closest(".icon")) {
        e.preventDefault();
        details.open = true;
        input.click();
      }
    });
    details?.querySelector("a.btn-plain").addEventListener("click", (e) => {
      e.preventDefault();
      form.reset();
      nameInput.value = form.dataset.current;
      form.querySelector("[data-error-summary]")?.remove();
      nameInput.removeAttribute("aria-invalid");
      nameInput.closest(".field").classList.remove("field-invalid");
      document.getElementById("username-error").hidden = true;
      input.dispatchEvent(new Event("change", { bubbles: true }));
      details.open = false;
      details.querySelector("summary").focus();
    });
    let generation = 0;
    remove?.addEventListener("change", () => {
      if (remove.checked) {
        generation++;
        loading = null;
        input.value = "";
        reset();
        show(null);
        refresh();
      }
    });
    /** 選んだ画像を確かめ、切り抜きの枠に出す */
    const choose = async (current) => {
      reset();
      const file = input.files?.[0];
      if (!file) return show(null);
      const head = new Uint8Array(await file.slice(0, 16).arrayBuffer());
      if (current !== generation) return;
      const problem = rules.iconFileError(file.size, head);
      if (problem) return show(problem);
      let image;
      try {
        image = await createImageBitmap(file);
      } catch {
        if (current === generation) show(rules.broken);
        return;
      }
      if (current !== generation) return;
      const tooLarge = rules.iconPixelsError(image.width, image.height);
      if (tooLarge) return show(tooLarge);
      show(null);
      // はじめは、枠を覆う最小の倍率で中央に置く
      const base = Math.max(SIZE / image.width, SIZE / image.height);
      state = { image, base, scale: base, x: (SIZE - image.width * base) / 2, y: (SIZE - image.height * base) / 2 };
      zoom.value = "1";
      cropper.hidden = false;
      draw();
    };
    input.addEventListener("change", () => {
      if (input.files?.length && remove) remove.checked = false;
      const current = ++generation;
      loading = choose(current)
        .catch(() => current === generation && show(rules.broken))
        .finally(() => {
          if (current === generation) loading = null;
        });
    });

    zoom.addEventListener("input", () => state && setZoom(Number(zoom.value)));

    // 指・マウス・ペンで動かす（画面上の移動量を枠の内側の大きさに直す）
    let drag = null;
    area.addEventListener("pointerdown", (e) => {
      if (!state) return;
      area.setPointerCapture(e.pointerId);
      drag = { x: e.clientX, y: e.clientY };
    });
    area.addEventListener("pointermove", (e) => {
      if (!state || !drag) return;
      const k = SIZE / area.getBoundingClientRect().width;
      move((e.clientX - drag.x) * k, (e.clientY - drag.y) * k);
      drag = { x: e.clientX, y: e.clientY };
    });
    for (const type of ["pointerup", "pointercancel"]) area.addEventListener(type, () => (drag = null));

    // キーボード: 矢印キーで動かす（Shift で大きく）、＋・−で大きさを変える
    area.addEventListener("keydown", (e) => {
      if (!state) return;
      const step = e.shiftKey ? SIZE / 8 : SIZE / 32;
      const moves = { ArrowLeft: [step, 0], ArrowRight: [-step, 0], ArrowUp: [0, step], ArrowDown: [0, -step] };
      if (moves[e.key]) move(...moves[e.key]);
      else if (e.key === "+" || e.key === "=") setZoom(Number(zoom.value) + 0.1);
      else if (e.key === "-") setZoom(Number(zoom.value) - 0.1);
      else return;
      e.preventDefault();
    });

    form.addEventListener("submit", (e) => {
      if (loading || (input.getAttribute("aria-invalid") === "true" && input.files?.length)) {
        e.preventDefault();
        return;
      }
      if (!state) return;
      e.preventDefault();
      const out = document.createElement("canvas");
      out.width = SIZE;
      out.height = SIZE;
      drawCrop(out.getContext("2d"), SIZE);
      const current = generation;
      out.toBlob((blob) => {
        if (current !== generation) return;
        try {
          const files = new DataTransfer();
          files.items.add(new File([blob], "icon.png", { type: "image/png" }));
          input.files = files.files;
        } catch {
          // 差し替えられないブラウザーでは、選んだ画像をそのまま送る（サーバーが中央を切り抜く）
        }
        form.submit();
      }, "image/png");
    });
  }
}
