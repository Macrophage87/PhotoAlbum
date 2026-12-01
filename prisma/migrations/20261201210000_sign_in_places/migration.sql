-- Where a member is signed in, so they (and the admin) can see and end each place: when a browser session was last
-- used and a plain name for it ("Chrome on a Windows computer"), and which browser session said yes to each phone,
-- so signing out a lost phone can sign out that phone's browser too. All additive; existing rows keep working.
ALTER TABLE "Session" ADD COLUMN "lastUsedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;
ALTER TABLE "Session" ADD COLUMN "name" TEXT;
ALTER TABLE "DeviceToken" ADD COLUMN "sessionId" TEXT;
ALTER TABLE "PhoneLink" ADD COLUMN "sessionId" TEXT;
