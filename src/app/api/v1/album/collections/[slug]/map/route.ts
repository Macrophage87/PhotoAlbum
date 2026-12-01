import { getApiViewer } from "@/lib/auth/viewer";
import { appMap } from "@/lib/app-api/map";

export const dynamic = "force-dynamic";

/** One collection's map for the app, members only: where its photographs were taken. */
export async function GET(request: Request, { params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  return appMap(await getApiViewer(request), { kind: "collection", slug }, new URL(request.url).searchParams);
}
