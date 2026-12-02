-- The phone's Timeline runs newest first with undated photos last ("takenAt" DESC NULLS LAST, id DESC). The plain
-- "takenAt" index read backwards puts the undated first, so it could not serve that order and every page sorted the
-- whole album. Written here rather than in schema.prisma, which cannot say NULLS LAST (like the vector indexes).
CREATE INDEX IF NOT EXISTS "Photo_takenAt_desc_id_idx" ON "Photo" ("takenAt" DESC NULLS LAST, "id" DESC);
