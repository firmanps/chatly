ALTER TYPE "MessageType" ADD VALUE 'IMAGE';
CREATE TYPE "MediaState" AS ENUM ('PENDING', 'ACTIVE', 'DELETING');

CREATE TABLE "media_assets" (
  "id" UUID NOT NULL,
  "public_id" TEXT NOT NULL,
  "restricted" BOOLEAN NOT NULL,
  "state" "MediaState" NOT NULL DEFAULT 'PENDING',
  "cleanup_after" TIMESTAMPTZ(3),
  CONSTRAINT "media_assets_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX "media_assets_public_id_key" ON "media_assets" ("public_id");
CREATE INDEX "media_assets_cleanup_after_idx" ON "media_assets" ("cleanup_after");

ALTER TABLE "users" ADD COLUMN "avatar_asset_id" UUID;
CREATE UNIQUE INDEX "users_avatar_asset_id_key" ON "users" ("avatar_asset_id");
ALTER TABLE "users" ADD CONSTRAINT "users_avatar_asset_id_fkey"
  FOREIGN KEY ("avatar_asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

CREATE TABLE "attachments" (
  "id" UUID NOT NULL,
  "message_id" UUID NOT NULL,
  "asset_id" UUID,
  "mime_type" VARCHAR(50) NOT NULL,
  "size_bytes" INTEGER NOT NULL,
  "width" INTEGER NOT NULL,
  "height" INTEGER NOT NULL,
  CONSTRAINT "attachments_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "attachments_message_id_fkey"
    FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  CONSTRAINT "attachments_asset_id_fkey"
    FOREIGN KEY ("asset_id") REFERENCES "media_assets"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE UNIQUE INDEX "attachments_message_id_key" ON "attachments" ("message_id");
CREATE UNIQUE INDEX "attachments_asset_id_key" ON "attachments" ("asset_id");
