ALTER TABLE "conversations"
  ADD COLUMN "avatar" TEXT,
  ADD COLUMN "avatar_asset_id" UUID;

CREATE UNIQUE INDEX "conversations_avatar_asset_id_key"
  ON "conversations"("avatar_asset_id");

ALTER TABLE "conversations"
  ADD CONSTRAINT "conversations_avatar_asset_id_fkey"
  FOREIGN KEY ("avatar_asset_id") REFERENCES "media_assets"("id")
  ON DELETE RESTRICT ON UPDATE CASCADE;
