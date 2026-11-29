import { getApiViewer } from "@/lib/auth/viewer";
import { appMap } from "@/lib/app-api/map";

export const dynamic = "force-dynamic";

/** The whole album's map for the app, members only: as `/api/map/geojson` answers a member (see `appMap`). */
export async function GET(request: Request) {
  return appMap(await getApiViewer(request), { kind: "album" }, new URL(request.url).searchParams);
}
