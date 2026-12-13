BEGIN;

DROP INDEX "conversation_members_active_owner_key";

ALTER TYPE "ConversationRole" RENAME TO "ConversationRole_legacy";
CREATE TYPE "ConversationRole" AS ENUM ('MEMBER', 'ADMIN');

ALTER TABLE "conversation_members" ALTER COLUMN "role" DROP DEFAULT;
ALTER TABLE "conversation_members" ALTER COLUMN "role" TYPE "ConversationRole"
  USING (CASE WHEN "role"::text = 'OWNER' THEN 'ADMIN' ELSE "role"::text END)::"ConversationRole";
ALTER TABLE "conversation_members" ALTER COLUMN "role" SET DEFAULT 'MEMBER';
DROP TYPE "ConversationRole_legacy";

-- Repair any existing nonempty group that has no active administrator.
WITH successors AS (
  SELECT DISTINCT ON (member."conversation_id") member."id"
  FROM "conversation_members" member
  JOIN "conversations" conversation ON conversation."id" = member."conversation_id"
  WHERE conversation."type" = 'GROUP' AND member."left_at" IS NULL
    AND NOT EXISTS (
      SELECT 1 FROM "conversation_members" admin
      WHERE admin."conversation_id" = member."conversation_id"
        AND admin."left_at" IS NULL AND admin."role" = 'ADMIN'
    )
  ORDER BY member."conversation_id", member."joined_at", member."id"
)
UPDATE "conversation_members" member SET "role" = 'ADMIN'
FROM successors WHERE member."id" = successors."id";

COMMIT;
