import { Card, ConfirmSubmitButton } from "@/components/ui";
import { removeLeaverUploads } from "@/app/admin/leave-actions";

type Request = { userId: string; name: string | null; email: string; keepUploads: boolean; createdAt: Date; photos: number };

const day = new Intl.DateTimeFormat("en", { dateStyle: "medium" });

/**
 * Members who asked on Your account to leave the album, and what they want done with what they added. Removing their
 * things (when they asked for that) puts their photos in the trash and deletes their routes; the account itself is
 * removed with the Remove button in Members below, as any member's is.
 */
export function LeaveRequestsAdmin({ requests }: { requests: Request[] }) {
  return (
    <Card className="divide-y divide-border" data-testid="leave-requests">
      {requests.map((r) => (
        <div key={r.userId} className="p-4 space-y-2">
          <div className="font-medium">{r.name?.trim() || r.email}</div>
          <p className="text-sm text-muted">
            Asked on {day.format(r.createdAt)}. Their photos and routes: <strong>{r.keepUploads ? "keep them in the album" : "remove them"}</strong>.
          </p>
          {!r.keepUploads && r.photos > 0 && (
            <form action={removeLeaverUploads}>
              <input type="hidden" name="userId" value={r.userId} />
              <ConfirmSubmitButton variant="danger" size="sm" confirmMessage={`Put ${r.photos} photo${r.photos === 1 ? "" : "s"} in the trash and delete their routes?`}>
                Remove their {r.photos} photo{r.photos === 1 ? "" : "s"} and their routes
              </ConfirmSubmitButton>
            </form>
          )}
          <p className="text-sm text-muted">
            {r.keepUploads || r.photos === 0 ? "Then" : "Next"} remove the member under Members below. {r.keepUploads ? "What they added passes to you." : "Photos in the trash can be deleted for good from the Trash page."}
          </p>
        </div>
      ))}
    </Card>
  );
}
