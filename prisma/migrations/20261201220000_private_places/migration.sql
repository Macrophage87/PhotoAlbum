-- Private places: circles (usually a home) inside which track points and photographs' places are sent to signed-in
-- members only. A new, empty table: nothing existing is touched.
CREATE TABLE "PrivatePlace" (
    "id" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "lat" DOUBLE PRECISION NOT NULL,
    "lng" DOUBLE PRECISION NOT NULL,
    "radiusM" INTEGER NOT NULL DEFAULT 500,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdById" TEXT,
    CONSTRAINT "PrivatePlace_pkey" PRIMARY KEY ("id")
);

-- A place added, moved or removed changes what a visitor's map may show: no map worked out before it is answered
-- from afterwards (see the map_version migration).
CREATE CONSTRAINT TRIGGER "PrivatePlace_map_changed" AFTER INSERT OR UPDATE OR DELETE ON "PrivatePlace" DEFERRABLE INITIALLY DEFERRED FOR EACH ROW
  EXECUTE FUNCTION "map_version_bump"('access');
