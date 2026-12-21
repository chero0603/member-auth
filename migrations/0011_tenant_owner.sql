-- 事業者の最後の代表者を、解除やほかの役割への変更で外さない（docs/rules.md「事業者とスタッフ」）。
-- organization プラグインも数えてから断るが、同時の操作では両方が通り得るので、DB でも断る
CREATE TRIGGER "tenantMember_keep_owner_on_update" BEFORE UPDATE OF "role" ON "tenantMember"
WHEN OLD."role" = 'owner' AND NEW."role" <> 'owner'
  AND (SELECT count(*) FROM "tenantMember" WHERE "organizationId" = OLD."organizationId" AND "role" = 'owner') <= 1
BEGIN
  SELECT RAISE(ABORT, 'last owner');
END;

CREATE TRIGGER "tenantMember_keep_owner_on_delete" BEFORE DELETE ON "tenantMember"
WHEN OLD."role" = 'owner'
  AND (SELECT count(*) FROM "tenantMember" WHERE "organizationId" = OLD."organizationId" AND "role" = 'owner') <= 1
BEGIN
  SELECT RAISE(ABORT, 'last owner');
END;
