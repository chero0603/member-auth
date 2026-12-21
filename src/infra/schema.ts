// Better Auth が管理しないアプリ側のテーブル。
// プラグインとして登録すると、マイグレーション生成（scripts/generate-migration.mjs）の対象になる。
// このファイルは Node から直接読み込むため、相対 import を書かない。
import type { BetterAuthOptions, BetterAuthPlugin } from "better-auth";
import type { OrganizationOptions } from "better-auth/plugins/organization";

export const appTables = {
  id: "app-tables",
  schema: {
    // 会員のユーザーネーム・アイコン・氏名・読み（カナ）・電話番号（本人の入力）。input: false なので /api/auth/update-user からは変えられず、
    // 画面（/signup・/onboarding・/mypage/public-profile・/profile・/phone/change）からだけ登録・変更する
    user: {
      fields: {
        username: { type: "string", required: false, input: false },
        // アイコンの画像の R2 のキー（推測できない乱数。src/infra/icons.ts）。配信の URL は /icons/<キー>.webp
        iconKey: { type: "string", required: false, input: false, unique: true },
        // Better Auth の image（以前の会員情報に残っている Google・LINE の画像の URL）は、画面にも API にも出さない。
        // 同じ名前の欄を上書きして、Better Auth の応答（/api/auth/get-session など）から外す
        image: { type: "string", required: false, input: false, returned: false },
        familyName: { type: "string", required: false, input: false },
        givenName: { type: "string", required: false, input: false },
        // 全角カタカナ（src/domain/kana.ts）
        familyNameKana: { type: "string", required: false, input: false },
        givenNameKana: { type: "string", required: false, input: false },
        // ハイフンなしの 11 桁。確認コードでは確かめない連絡先で、1 つの会員だけが使える
        phoneNumber: { type: "string", required: false, input: false, unique: true },
      },
    },
    // ログインに使った端末（ブラウザ）の記録。新しい端末からのログイン通知に使う
    knownDevice: {
      fields: {
        userId: {
          type: "string",
          required: true,
          references: { model: "user", field: "id", onDelete: "cascade" },
          index: true,
        },
        deviceIdHash: { type: "string", required: true, index: true },
        label: { type: "string", required: true },
        firstSeenAt: { type: "date", required: true },
        lastSeenAt: { type: "date", required: true },
        // 新しい端末として扱った日時（登録直後の端末は null）
        notifiedAt: { type: "date", required: false },
      },
    },
    // 送信回数などの制限（メールのコード送信、通知メール）
    throttle: {
      fields: {
        key: { type: "string", required: true, unique: true },
        count: { type: "number", required: true },
        windowStart: { type: "number", required: true },
        lastAt: { type: "number", required: true },
      },
    },
    // 登録・会員情報変更・退会の完了通知。送信に失敗した場合も、再試行できるよう送信済みまで保持する
    mailOutbox: {
      fields: {
        to: { type: "string", required: true },
        subject: { type: "string", required: true },
        text: { type: "string", required: true },
        attempts: { type: "number", required: true },
        state: { type: "string", required: true, index: true },
        nextAttemptAt: { type: "date", required: true, index: true },
        lockedUntil: { type: "date", required: false },
      },
    },
    // 会員・サービス管理者・事業者スタッフの操作の記録（src/domain/audit.ts）。操作した人や対象を消しても残すので、
    // ID は参照（外部キー）にしない。連絡先・IP アドレスなどの値は入れない。actorType は操作した人の種類、
    // targetType は対象の ID が指すもの、device は端末名（User-Agent そのものは残さない）。
    // reason は、管理者が入力した操作の理由（会員の連絡先の修正と利用の停止・再開のとき）
    auditLog: {
      fields: {
        actorId: { type: "string", required: true, index: true },
        actorType: { type: "string", required: true },
        action: { type: "string", required: true },
        targetType: { type: "string", required: true },
        targetId: { type: "string", required: true, index: true },
        device: { type: "string", required: false },
        reason: { type: "string", required: false },
        createdAt: { type: "date", required: true, index: true },
      },
    },
  },
} satisfies BetterAuthPlugin;

/**
 * サービス管理者のテーブル。会員とはテーブルごと分ける（src/infra/admin-auth.ts）。
 * 招待は、パスキーの無い管理者の行と、登録の期限（inviteExpiresAt）で表す
 */
export const adminModels = {
  user: {
    modelName: "adminUser",
    additionalFields: {
      inviteExpiresAt: { type: "date", required: false, input: false },
      disabledAt: { type: "date", required: false, input: false },
      // 前に管理者だった人の、招待し直しか。取り消しても、誰の操作かが分かるように行を残す
      joinedBefore: { type: "boolean", required: true, defaultValue: false, input: false },
    },
  },
  session: {
    modelName: "adminSession",
    additionalFields: {
      // ログインに使ったパスキー。メールのコードだけのログインでは空で、管理の操作はできない。
      // パスキーを消すと、そのパスキーでのログインも DB が消す
      passkeyId: {
        type: "string",
        required: false,
        input: false,
        references: { model: "passkey", field: "id", onDelete: "cascade" },
      },
    },
  },
  account: { modelName: "adminAccount" },
  verification: { modelName: "adminVerification" },
} satisfies Pick<BetterAuthOptions, "user" | "session" | "account" | "verification">;

/** サービス管理者のパスキーは 1 人 1 つ（同時に登録しても、DB が 2 つ目を断る）。passkey プラグインの後に置く */
export const adminTables = {
  id: "admin-tables",
  schema: {
    passkey: {
      modelName: "adminPasskey",
      fields: {
        userId: { type: "string", required: true, unique: true, references: { model: "user", field: "id" } },
      },
    },
  },
} satisfies BetterAuthPlugin;

/**
 * 事業者スタッフのテーブル。会員・サービス管理者とはテーブルごと分ける（src/infra/staff-auth.ts）。
 * 事業者・所属・招待は organization プラグインの標準のテーブルを、名前だけ変えて使う
 */
export const staffModels = {
  user: { modelName: "staffUser" },
  session: { modelName: "staffSession" },
  account: { modelName: "staffAccount" },
  verification: { modelName: "staffVerification" },
} satisfies Pick<BetterAuthOptions, "user" | "session" | "account" | "verification">;

/** organization プラグインに渡すテーブルの名前と、事業者の停止 */
export const tenantSchema = {
  organization: {
    modelName: "tenant",
    additionalFields: { disabledAt: { type: "date", required: false, input: false } },
  },
  member: { modelName: "tenantMember" },
  invitation: { modelName: "tenantInvitation" },
} satisfies OrganizationOptions["schema"];

/**
 * スタッフのパスキーのテーブル名と、代表者の招待。サービス管理者が送る代表者の招待には、招待したスタッフがいないので、
 * 招待した人（inviterId）を空にできるようにする（誰が招待したかは操作の記録に残る）。organization・passkey プラグインの後に置く
 */
export const staffTables = {
  id: "staff-tables",
  schema: {
    passkey: { modelName: "staffPasskey", fields: {} },
    invitation: {
      modelName: tenantSchema.invitation.modelName,
      fields: {
        inviterId: {
          type: "string",
          required: false,
          references: { model: "user", field: "id", onDelete: "set null" },
        },
      },
    },
  },
} satisfies BetterAuthPlugin;
