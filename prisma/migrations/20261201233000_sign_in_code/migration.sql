-- The short sign-in code that comes in the same email as the link, for typing on the device that asked for it.
-- Kept only as hashes; the attempt count caps guessing.
ALTER TABLE "MagicLinkToken" ADD COLUMN "requestHash" TEXT;
ALTER TABLE "MagicLinkToken" ADD COLUMN "codeHash" TEXT;
ALTER TABLE "MagicLinkToken" ADD COLUMN "codeAttempts" INTEGER NOT NULL DEFAULT 0;
CREATE INDEX "MagicLinkToken_requestHash_idx" ON "MagicLinkToken"("requestHash");
