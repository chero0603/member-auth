-- #93: 同じ LINE・Google のアカウント（providerId・accountId）は、1 つの会員だけが使える。
-- 新規登録の完了を同時に送っても、同じアカウントの会員が 2 人にならないようにする（src/infra/signup-completion.ts）
create unique index "account_providerId_accountId_uidx" on "account" ("providerId", "accountId");
