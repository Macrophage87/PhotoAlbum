-- A member's visits are counted per day apart from what they looked at: the Admin page's list of members needs how
-- many pages and when last, never which photograph, trip or collection. Visit rows stop carrying a member's id.
CREATE TABLE "MemberVisitDay" (
    "userId" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "visits" INTEGER NOT NULL DEFAULT 0,
    "last" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "MemberVisitDay_pkey" PRIMARY KEY ("userId", "day")
);
CREATE INDEX "MemberVisitDay_day_idx" ON "MemberVisitDay"("day");

-- What is already recorded is carried over as counts, then the visits themselves no longer name anybody.
INSERT INTO "MemberVisitDay" ("userId", "day", "visits", "last")
SELECT "userId", ("at" AT TIME ZONE 'UTC')::date, count(*)::int, max("at")
FROM "Visit" WHERE "userId" IS NOT NULL
GROUP BY 1, 2;

UPDATE "Visit" SET "userId" = NULL WHERE "userId" IS NOT NULL;
