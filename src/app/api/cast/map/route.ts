import { castMapData } from "@/lib/cast/map";

export const dynamic = "force-dynamic";

/**
 * The map a television draws while the phone shows it a map (see `lib/cast/map`). No sign-in: the address itself is
 * the album's signature, for one member's view of one map, for an hour.
 */
export async function GET(request: Request) {
  return castMapData(new URL(request.url).searchParams);
}
