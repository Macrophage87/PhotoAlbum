-- Wrong sign-in codes typed for an address, one row per address and day (UTC). The daily cap on wrong codes is
-- read from here, so it holds however many links or browsers the tries came through.
CREATE TABLE "SignInCodeFailure" (
    "email" TEXT NOT NULL,
    "day" DATE NOT NULL,
    "count" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "SignInCodeFailure_pkey" PRIMARY KEY ("email","day")
);
CREATE INDEX "SignInCodeFailure_day_idx" ON "SignInCodeFailure"("day");
