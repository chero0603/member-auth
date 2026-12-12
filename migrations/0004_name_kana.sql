-- scripts/generate-migration.mjs で生成
alter table "user" add column "familyNameKana" text;

alter table "user" add column "givenNameKana" text;
