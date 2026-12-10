// コードの再送ボタン: 次に送れるまでボタンを押せなくし、ボタンの下に残り時間を出す。
// 時間になったら自動で押せるようにする（サーバーが data-wait に残り秒数を入れる）。
for (const button of document.querySelectorAll("button[data-wait]")) {
  const until = Date.now() + Number(button.dataset.wait) * 1000;
  const time = new Date(until).toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
  const note = document.createElement("p");
  note.className = "hint resend-wait";
  note.setAttribute("aria-live", "polite");
  button.closest("form").after(note);
  const tick = () => {
    const left = Math.ceil((until - Date.now()) / 1000);
    if (left <= 0) {
      button.disabled = false;
      note.remove();
      return;
    }
    button.disabled = true;
    // 長く待つとき（送信回数の上限）は時刻で、短いときは残り秒数で出す
    note.textContent = left > 120 ? `${time}から再送できます` : `あと${left}秒で再送できます`;
    setTimeout(tick, 1000);
  };
  tick();
}
