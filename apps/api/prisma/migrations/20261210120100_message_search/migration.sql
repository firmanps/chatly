CREATE EXTENSION IF NOT EXISTS pg_trgm;
CREATE INDEX "messages_live_text_content_trgm_idx"
  ON "messages" USING GIN ("content" gin_trgm_ops)
  WHERE "deleted_at" IS NULL AND "type" = 'TEXT' AND "content" IS NOT NULL;
