-- scripts/generate-migration.mjs で生成
alter table "user" add column "iconKey" text;

create unique index "user_iconKey_uidx" on "user" ("iconKey");
