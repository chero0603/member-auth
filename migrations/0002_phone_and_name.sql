-- scripts/generate-migration.mjs で生成
alter table "user" add column "phoneNumber" text;

alter table "user" add column "phoneNumberVerified" integer;

alter table "user" add column "familyName" text;

alter table "user" add column "givenName" text;

create unique index "user_phoneNumber_uidx" on "user" ("phoneNumber");
