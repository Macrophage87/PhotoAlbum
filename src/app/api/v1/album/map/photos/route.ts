import { getApiViewer } from "@/lib/auth/viewer";
import { appMapPhotos } from "@/lib/app-api/map";

export const dynamic = "force-dynamic";

/** What the app shows of the photographs a pin was tapped on (`?ids=a,b,c`), members only. */
export async function GET(request: Request) {
  return appMapPhotos(await getApiViewer(request), new URL(request.url).searchParams);
}
