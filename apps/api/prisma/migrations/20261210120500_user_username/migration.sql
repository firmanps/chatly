BEGIN;
ALTER TABLE "users" ADD COLUMN "username" VARCHAR(40);
UPDATE "users" SET "username" = 'user_' || replace("id"::text, '-', '');
ALTER TABLE "users"
  ALTER COLUMN "username" SET NOT NULL,
  ADD CONSTRAINT "users_username_format" CHECK ("username" ~ '^[a-z0-9_]{3,40}$');
CREATE UNIQUE INDEX "users_username_key" ON "users" ("username");
CREATE INDEX "users_username_prefix_idx" ON "users" ("username" varchar_pattern_ops);
COMMIT;
