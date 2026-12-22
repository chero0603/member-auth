-- 0015 のマイグレーションから新しい Worker のデプロイまでに古い Worker が書いた行（actorType が既定の admin、
-- targetType が空）を、0015 と同じ規則（操作の名前）で埋め直す（#379。2026-12-22、PR #381 の審査で決定）。
-- 古い Worker が書くのは管理者とスタッフの操作だけ（staff.* はスタッフだけが行う）。新しい Worker は targetType を
-- 必ず書くので、その行（会員本人の操作を含む）は変わらない
update "auditLog" set
  "actorType" = case when "action" like 'staff.%' then 'staff' else 'admin' end,
  "targetType" = case
    when "action" like 'admin.%' then 'admin'
    when "action" like 'tenant.%' then 'tenant'
    when "action" in ('staff.invite', 'staff.cancel_invite') then 'invitation'
    when "action" like 'staff.%' then 'staff'
    when "action" like 'member.%' then 'member'
    else '' end
where "targetType" = '';
