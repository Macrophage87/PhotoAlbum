import { getTheme } from "@/themes";
import { Badge, buttonClasses } from "@/components/ui";
import { ShareBar } from "@/components/share/ShareBar";
import { DescriptionEditor } from "@/components/descriptions/DescriptionEditor";

export function CollectionHeader({ collection, shareUrl, save, describe, share, downloadUrl }: { collection: { title: string; description: string | null; descriptionMembersOnly?: boolean; themeKey: string; visibility: "PRIVATE" | "LINK" | "PUBLIC"; _count: { items: number } }; shareUrl?: string | null; /** Write the description here rather than on the settings page. Absent for anyone who may not arrange the collection. */ save?: (text: string) => Promise<void>; /** Ask the helper for one, with whatever is in the box as the note. */ describe?: (note: string) => Promise<string>; /** Show the description to everyone, or keep it for the family. */ share?: (everyone: boolean) => Promise<void>; /** Where a member downloads the whole collection as one zip. Absent for anybody else. */ downloadUrl?: string; }) {
  const theme = getTheme(collection.themeKey);
  const Art = theme.headerArt;
  return (
    <div className="relative">
      <div className="h-32 sm:h-44 overflow-hidden">
        <Art className="w-full h-full" />
      </div>
      <div className="mx-auto max-w-6xl px-4 sm:px-6 -mt-10 relative">
        <div className="bg-surface/95 backdrop-blur rounded-theme border border-border shadow-sm p-5 sm:p-6">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs uppercase tracking-wide text-muted">Collection</p>
              <h1 className="font-display text-3xl sm:text-4xl font-semibold leading-tight">{collection.title}</h1>
              <p className="text-muted mt-1">
                {collection._count.items} item{collection._count.items === 1 ? "" : "s"}
              </p>
            </div>
            {(collection.visibility !== "PRIVATE" || downloadUrl) && (
              <div className="flex flex-wrap items-center gap-3">
                {collection.visibility !== "PRIVATE" && (
                  <>
                    <Badge tone={collection.visibility === "PUBLIC" ? "success" : "warning"}>{collection.visibility === "PUBLIC" ? "Public" : "Shared by link"}</Badge>
                    {shareUrl && <ShareBar url={shareUrl} what="collection" />}
                  </>
                )}
                {/* A plain link, so the browser saves the zip as it arrives and shows its own progress. */}
                {downloadUrl && (
                  <a href={downloadUrl} download className={buttonClasses("secondary", "sm")} title="Saves every photo and clip in this collection to your computer as one zip file">
                    Download all
                  </a>
                )}
              </div>
            )}
          </div>
          {/* The description is read here, under the title, so this is where it is written. Nothing at all for a
              reader when there is none to read: an empty box belongs to whoever may fill it. */}
          {(save || collection.description) && (
            <div className="mt-3">
              <DescriptionEditor what="collection" description={collection.description} save={save} describe={describe} membersOnly={collection.descriptionMembersOnly} share={share} strangersCanOpen={collection.visibility !== "PRIVATE"} className="text-text/90" />
            </div>
          )}
        </div>
        {theme.motif && <div className="h-3 mt-3 rounded" style={{ backgroundImage: `url("${theme.motif.pattern}")`, backgroundRepeat: "repeat-x", backgroundPosition: "center", opacity: theme.motif.opacity }} />}
      </div>
    </div>
  );
}
