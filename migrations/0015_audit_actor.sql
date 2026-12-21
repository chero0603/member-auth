-- 操作の記録に、操作した人の種類・対象の種類・端末名を足す（#378。src/domain/audit.ts）。
-- 必須の列を後から足すため既定値を付け、今ある行は操作の名前から埋める（staff.* はスタッフだけが行う。
-- もういないスタッフの記録も、スタッフの操作として残すため、staffUser の行では決めない）。
-- このマイグレーションから新しい Worker のデプロイまでに古い Worker が書いた行は targetType が空で残るので、
-- 次のマイグレーションで同じ規則で埋め直す（#379）
alter table "auditLog" add column "actorType" text not null default 'admin';

alter table "auditLog" add column "targetType" text not null default '';

alter table "auditLog" add column "device" text;

update "auditLog" set "actorType" = 'staff' where "action" like 'staff.%';

update "auditLog" set "targetType" = case
  when "action" like 'admin.%' then 'admin'
  when "action" like 'tenant.%' then 'tenant'
  when "action" in ('staff.invite', 'staff.cancel_invite') then 'invitation'
  when "action" like 'staff.%' then 'staff'
  when "action" like 'member.%' then 'member'
  else '' end;

create index "auditLog_actorId_idx" on "auditLog" ("actorId");

create index "auditLog_targetId_idx" on "auditLog" ("targetId");
