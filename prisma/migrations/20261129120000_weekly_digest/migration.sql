-- The weekly "what's new" email: off for everyone until they turn it on, and when the last one was sent.
ALTER TABLE "User" ADD COLUMN "weeklyDigest" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "User" ADD COLUMN "digestSentAt" TIMESTAMP(3);
