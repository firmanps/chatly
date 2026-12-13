ALTER TABLE "conversation_members"
  ADD COLUMN "archived" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "cleared_through_sequence" BIGINT;
