ALTER TABLE "users" ADD COLUMN "last_seen_at" TIMESTAMPTZ(3);

ALTER TABLE "messages"
    ADD COLUMN "reply_to_id" UUID,
    ADD COLUMN "edited_at" TIMESTAMPTZ(3),
    ADD COLUMN "deleted_at" TIMESTAMPTZ(3),
    ADD COLUMN "original_payload_hash" VARCHAR(64),
    ADD CONSTRAINT "messages_reply_to_id_fkey"
        FOREIGN KEY ("reply_to_id") REFERENCES "messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
    ADD CONSTRAINT "messages_tombstone_content_check"
        CHECK ("deleted_at" IS NULL OR "content" IS NULL);
