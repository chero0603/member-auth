-- scripts/generate-migration.mjs で生成
create table "mailOutbox" ("id" text not null primary key, "to" text not null, "subject" text not null, "text" text not null, "attempts" integer not null, "state" text not null, "nextAttemptAt" date not null, "lockedUntil" date);

create index "mailOutbox_state_idx" on "mailOutbox" ("state");

create index "mailOutbox_nextAttemptAt_idx" on "mailOutbox" ("nextAttemptAt");
