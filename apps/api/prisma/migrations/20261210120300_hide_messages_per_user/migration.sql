CREATE TABLE "hidden_messages" (
  "user_id" UUID NOT NULL,
  "message_id" UUID NOT NULL,
  CONSTRAINT "hidden_messages_pkey" PRIMARY KEY ("user_id", "message_id"),
  CONSTRAINT "hidden_messages_user_id_fkey" FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "hidden_messages_message_id_fkey" FOREIGN KEY ("message_id") REFERENCES "messages"("id") ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX "hidden_messages_message_id_idx" ON "hidden_messages"("message_id");
