import { getApiViewer } from "@/lib/auth/viewer";
import { appPeople } from "@/lib/app-api/people";

export const dynamic = "force-dynamic";

/** The album's people and pets for the app's People screen, each with a picture of them and how many items they are in. */
export async function GET(request: Request) {
  const viewer = await getApiViewer(request);
  if (viewer.kind !== "user") return Response.json({ error: "Unauthorized" }, { status: 401 });
  return Response.json(await appPeople());
}
