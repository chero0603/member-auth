// 入力フォームの欄ごとの検査（/assets/form.js。先に読み込む /assets/field-rules.js の規則を使う）。
// 欄を離れたとき（何か入力されているときだけ）に整形してから確かめ、誤りをその欄のそばに出す。入力の途中では出さず、
// 直したらすぐ消す。送るボタンは止めない（送ったときは、サーバーが同じ規則で確かめる。src/domain/fields.ts）。
// 欄の作りは src/http/views/fields.ts（data-rule・data-label と、<id>-error の誤りの文）
// ほかのスクリプトと名前がぶつからないよう、ブロックの中に置く
{
  const { fieldError, normalizeField } = globalThis.memberAuthFields;

  /** 欄のそばの誤りの文を出す・消す。message が null なら消す */
  function show(input, message) {
    const error = document.getElementById(`${input.id}-error`);
    if (!error) return;
    error.textContent = message ?? "";
    error.hidden = !message;
    if (message) input.setAttribute("aria-invalid", "true");
    else input.removeAttribute("aria-invalid");
    input.closest(".field")?.classList.toggle("field-invalid", Boolean(message));
  }

  for (const input of document.querySelectorAll("input[data-rule]")) {
    const { rule, label } = input.dataset;
    input.addEventListener("blur", () => {
      if (input.value === "") return;
      const normalized = normalizeField(rule, input.value);
      if (normalized !== input.value) input.value = normalized;
      show(input, fieldError(rule, label, input.value));
    });
    input.addEventListener("input", () => {
      // 誤りが出ている欄だけ、直ったらすぐ消す（新しい誤りは、欄を離れるまで出さない）
      if (input.getAttribute("aria-invalid") === "true" && !fieldError(rule, label, input.value)) show(input, null);
    });
  }

  // 送ったあとの誤りの一覧にフォーカスを移す（読み上げとキーボードで、すぐに直す欄へ進めるように）
  document.querySelector("[data-error-summary]")?.focus();
}
