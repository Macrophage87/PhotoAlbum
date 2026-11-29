import { getApiViewer } from "@/lib/auth/viewer";
import { appMap } from "@/lib/app-api/map";

export const dynamic = "force-dynamic";

/** One trip's map for the app, members only: its photographs and its tracks, as the trip's map page draws them. */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return appMap(await getApiViewer(request), { kind: "trip", slug }, new URL(request.url).searchParams);
}
