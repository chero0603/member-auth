// login のフォームでだけ使う入力欄
import { field } from "../../http/forms.ts";

/** Turnstile（ボット対策）の応答。メールアドレス・電話番号でのログインのフォームが送る */
export const turnstileToken = { "cf-turnstile-response": field };
