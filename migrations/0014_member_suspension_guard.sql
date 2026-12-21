-- 利用を停止した会員に、ログインの状態とログイン方法を足さない（docs/rules.md「会員の利用停止」）。
-- admin プラグインは、ログインの状態を作る前に停止を読んでから断るが、読んだ後に停止されると通り得る。
-- また、LINE・Google の自動のつなぎ込みは、ログインの状態を作る前にログイン方法を足すので、DB で同じ文の中で断る
CREATE TRIGGER "session_refuse_suspended" BEFORE INSERT ON "session"
WHEN (SELECT "banned" FROM "user" WHERE "id" = NEW."userId") = 1
BEGIN
  SELECT RAISE(ABORT, 'suspended');
END;

CREATE TRIGGER "account_refuse_suspended" BEFORE INSERT ON "account"
WHEN (SELECT "banned" FROM "user" WHERE "id" = NEW."userId") = 1
BEGIN
  SELECT RAISE(ABORT, 'suspended');
END;
