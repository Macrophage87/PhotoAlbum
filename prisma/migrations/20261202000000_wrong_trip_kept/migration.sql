-- What a member said does belong on a trip after the album asked whether it was another trip's (src/lib/trips/mismatch.ts).
-- A constant default: added without rewriting the table.
ALTER TABLE "Trip" ADD COLUMN "wrongTripKept" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[];
