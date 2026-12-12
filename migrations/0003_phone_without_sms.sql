-- 手で書いたマイグレーション（#89）。電話番号を SMS で確かめなくなったので、ハイフンなしの 11 桁（0 から始まる国内の形）にそろえ、
-- 確認済みかどうかの列を消す。SMS で確かめる前の番号（確認済みでないもの）は、登録していなかったものとして消す
UPDATE "user" SET "phoneNumber" = NULL WHERE "phoneNumber" IS NOT NULL AND "phoneNumberVerified" IS NOT 1;

UPDATE "user" SET "phoneNumber" = '0' || substr("phoneNumber", 4) WHERE "phoneNumber" LIKE '+81%';

ALTER TABLE "user" DROP COLUMN "phoneNumberVerified";
