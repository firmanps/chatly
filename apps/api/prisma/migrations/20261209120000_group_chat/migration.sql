ALTER TABLE "conversation_members"
    ADD COLUMN "left_at" TIMESTAMPTZ(3),
    ADD COLUMN "joined_after_sequence" BIGINT NOT NULL DEFAULT 0,
    ADD CONSTRAINT "conversation_members_read_boundary_check"
        CHECK ("joined_after_sequence" >= 0 AND "last_read_sequence" >= "joined_after_sequence");

CREATE UNIQUE INDEX "conversation_members_active_owner_key"
    ON "conversation_members" ("conversation_id")
    WHERE "role" = 'OWNER' AND "left_at" IS NULL;
