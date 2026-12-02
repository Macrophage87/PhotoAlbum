-- A second fingerprint that ignores a file's details: the hash of its decoded, upright pixels. Nullable and filled
-- in by a gentle background job, so nothing is rewritten when this is applied.
ALTER TABLE "Photo" ADD COLUMN "pixelHash" TEXT;
CREATE INDEX "Photo_pixelHash_idx" ON "Photo"("pixelHash");

-- Uploads that were the same picture as one already in the album, so a phone asking after the upload hears where
-- it went and what it added.
CREATE TABLE "PhotoMerge" (
    "fromId" TEXT NOT NULL,
    "intoId" TEXT NOT NULL,
    "details" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "byId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "PhotoMerge_pkey" PRIMARY KEY ("fromId")
);
CREATE INDEX "PhotoMerge_intoId_idx" ON "PhotoMerge"("intoId");
ALTER TABLE "PhotoMerge" ADD CONSTRAINT "PhotoMerge_intoId_fkey" FOREIGN KEY ("intoId") REFERENCES "Photo"("id") ON DELETE CASCADE ON UPDATE CASCADE;
