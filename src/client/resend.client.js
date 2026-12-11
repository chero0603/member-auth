// コードの再送ボタン: 次に送れるまでボタンを押せなくし、ボタンの下に残り時間を出す。
// 時間になったら自動で押せるようにする（サーバーが data-wait に残り秒数を入れる）。
for (const button of document.querySelectorAll("button[data-wait]")) {
  const until = Date.now() + Number(button.dataset.wait) * 1000;
  const at = new Date(until);
  const time = at.toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit" });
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
    // 長く待つとき（送信回数の上限）は時刻で、短いときは残り秒数で出す。時刻が今日でなければ「明日」を付ける
    // （上限の期間は最長 1 日なので、今日か明日のどちらか。サーバーの案内 src/domain/ua.ts の resumeTime と同じ）
    const day = at.toDateString() === new Date().toDateString() ? "" : "明日 ";
    note.textContent = left > 120 ? `${day}${time}から再送できます` : `あと${left}秒で再送できます`;
    setTimeout(tick, 1000);
  };
  tick();
}
