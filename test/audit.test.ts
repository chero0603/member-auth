// 操作の記録の規則（src/domain/audit.ts）。記録と一覧の DB の読み書きは test/admin-db.test.ts で確かめる
import assert from "node:assert/strict";
import { decision as test } from "./decision.ts";
import {
  ACTOR_TYPE_IDS,
  ACTOR_TYPES,
  AUDIT_ACTIONS,
  AUDIT_LOG_DAYS,
  MEMBER_HISTORY_SIZE,
} from "../src/domain/audit.ts";

test("記録は 1 年（365 日）残す", () => {
  assert.equal(AUDIT_LOG_DAYS, 365);
});

test("マイページの最近の操作は 20 件出す", () => {
  assert.equal(MEMBER_HISTORY_SIZE, 20);
});

test("操作した人の種類は会員・管理者・スタッフの 3 つで、画面ではその呼び名で出す", () => {
  assert.deepEqual(
    ACTOR_TYPE_IDS.map((id) => [id, ACTOR_TYPES[id]]),
    [
      ["member", "会員"],
      ["admin", "管理者"],
      ["staff", "スタッフ"],
    ],
  );
});

test("操作ごとに、画面での呼び名と対象の種類を決める（招待の取り消しなど、対象の ID が招待のものは invitation）", () => {
  assert.deepEqual(
    Object.entries(AUDIT_ACTIONS).map(([action, { label, target }]) => [action, label, target]),
    [
      ["admin.invite", "管理者を招待", "admin"],
      ["admin.cancel_invite", "管理者の招待を取り消し", "admin"],
      ["admin.disable", "管理者を停止", "admin"],
      ["admin.reset_passkey", "管理者のパスキーをやり直し", "admin"],
      ["tenant.create", "事業者を作成", "tenant"],
      ["tenant.invite", "事業者の代表者を招待", "tenant"],
      ["tenant.cancel_invite", "事業者の招待を取り消し", "tenant"],
      ["tenant.disable", "事業者を停止", "tenant"],
      ["tenant.enable", "事業者を再開", "tenant"],
      ["staff.invite", "スタッフを招待", "invitation"],
      ["staff.cancel_invite", "スタッフの招待を取り消し", "invitation"],
      ["staff.change_role", "スタッフの役割を変更", "staff"],
      ["staff.remove", "スタッフを解除", "staff"],
      ["member.change_email", "会員のメールアドレスを変更", "member"],
      ["member.remove_phone", "会員の電話番号を外す", "member"],
      ["member.suspend", "会員の利用を停止", "member"],
      ["member.resume", "会員の利用を再開", "member"],
      ["account.sign_in", "ログイン", "member"],
      ["account.sign_out", "ログアウト", "member"],
      ["account.sign_out_others", "ほかの端末をログアウト", "member"],
      ["account.change_email", "メールアドレスを変更", "member"],
      ["account.change_phone", "電話番号を変更", "member"],
      ["account.add_passkey", "パスキーを追加", "member"],
      ["account.remove_passkey", "パスキーを削除", "member"],
      ["account.link_line", "LINEを追加", "member"],
      ["account.link_google", "Googleを追加", "member"],
      ["account.unlink_line", "LINEを解除", "member"],
      ["account.unlink_google", "Googleを解除", "member"],
      ["account.delete", "退会", "member"],
    ],
  );
});
