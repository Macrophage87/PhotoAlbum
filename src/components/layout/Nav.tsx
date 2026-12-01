import Link from "next/link";
import { db } from "@/lib/db";
import type { Viewer } from "@/lib/auth/viewer";
import { UserMenu } from "./UserMenu";
import { MobileNav, type NavLink } from "./MobileNav";
import { MoreMenu } from "./MoreMenu";
import { SearchBox } from "@/components/search/SearchBox";
import { RejudgeNotice } from "./RejudgeNotice";
import { BarLink } from "./BarLink";
import { NOT_TRASHED } from "@/lib/photos/trash";
import { mlConfigured } from "@/lib/ml/client";

/** What a member uses every visit: always in the bar. */
const everyday: NavLink[] = [
  { href: "/", label: "Trips" },
  { href: "/new", label: "New photos" },
  { href: "/timeline", label: "Timeline" },
  { href: "/map", label: "Map" },
  { href: "/favorites", label: "Favorites" },
  { href: "/upload", label: "Upload" },
];
/** What a visitor may open: what a public trip can show them. */
const forVisitors: NavLink[] = [
  { href: "/", label: "Trips" },
  { href: "/timeline", label: "Timeline" },
  { href: "/map", label: "Map" },
];

/**
 * What a member reaches for now and then: behind "More" on a laptop, listed with the rest on a phone. Each says in
 * a line what it is for, since its name alone may not.
 */
const occasional = (ml: boolean): NavLink[] => [
  { href: "/people", label: "People", hint: "Put names to the faces in photos" },
  { href: "/review", label: "Review uploads", hint: "Add notes and dates to new photos" },
  ...(ml ? [{ href: "/graph", label: "Look-alike photos", hint: "Photos that look like each other" }] : []),
  { href: "/music", label: "Music", hint: "Songs to play with a slideshow" },
];

/**
 * The bar across the top of every page.
 *
 * An admin has fifteen places to go, and a laptop has room for about half of them beside a search box, so the bar
 * shows the everyday ones, the search box, the family's guide and "More", which folds the rest (who is signed in,
 * and Sign out) away. Below a laptop's width the rest goes into a "Menu" button instead. Help and Search stay in the
 * bar at every width, as words: Help is the page for whoever is least sure what anything else does, and Search is
 * the quickest way to one photo.
 *
 * A visitor also gets "Send a note" in the bar at every width, outside the phone's menu: the link at the foot of the
 * page sits below every photo of a trip, which is too far down to find.
 */
export async function Nav({ viewer }: { viewer: Viewer }) {
  const signedIn = viewer.kind === "user";
  const admin = signedIn && viewer.user.role === "ADMIN";
  // Visitors' notes wait for an admin: how many are new is shown beside Admin, to admins only.
  const [unreadNotes, unfiled] = await Promise.all([
    admin ? db.visitorNote.count({ where: { readAt: null } }) : 0,
    // Photos that matched no trip: listed, with how many, for as long as there are any, so they are never lost.
    signedIn ? db.photo.count({ where: { tripId: null, ...NOT_TRASHED } }) : 0,
  ]);
  const help: NavLink = { href: "/guide", label: "Help" };
  const search: NavLink = { href: "/search", label: "Search" };
  const inBar: NavLink[] = signedIn ? everyday : forVisitors;
  const adminLink: NavLink[] = admin ? [{ href: "/admin", label: "Admin" }, ...(unreadNotes ? [{ href: "/admin/notes", label: `New notes (${unreadNotes})` }] : [])] : [];
  const privacy: NavLink[] = signedIn ? [{ href: "/privacy", label: "Privacy", hint: "What the album keeps, and who sees it" }] : [];
  const noTrip: NavLink[] = signedIn && unfiled ? [{ href: "/photos", label: `Photos without a trip (${unfiled})`, hint: "They matched no trip's dates" }] : [];
  const inMore: NavLink[] = signedIn ? [...noTrip, ...occasional(mlConfigured()), ...adminLink, ...privacy] : [];
  // The phone's menu has everything else; Help, and Search for a member, are in the bar beside it.
  const all: NavLink[] = [...inBar, ...inMore, ...(signedIn ? [] : [search])];
  const note = (tight = "") =>
    !signedIn && (
      <Link href="/note" prefetch={false} className={`inline-flex items-center min-h-10 pointer-coarse:min-h-11 px-2.5 py-1.5 rounded-theme border border-border hover:bg-surface-alt whitespace-nowrap ${tight}`} data-testid="nav-note">
        Send a note
      </Link>
    );
  const barLink = "inline-flex items-center min-h-10 pointer-coarse:min-h-11 px-2.5 py-1.5 rounded-theme hover:bg-surface-alt whitespace-nowrap";
  // On a phone with "Bigger text" on, the bar's words take all the room there is: their padding is trimmed so that
  // Menu stays on the screen, and on the narrowest phones the icons beside Search and Menu give way to the words.
  const phoneTight = "[.large-text_&]:px-1.5";
  const narrowNoIcon = "max-[340px]:hidden max-[380px]:[.large-text_&]:hidden";

  return (
    // Clipped sideways as a last resort: a bar that is still too wide must never make the whole page (and the photo
    // viewer over it) wider than the screen. Up and down it is not clipped, so the phone's menu can open below it.
    <header className="border-b border-border bg-surface/80 backdrop-blur sticky top-0 z-40 overflow-x-clip">
      <div className="relative mx-auto max-w-6xl px-4 max-sm:[.large-text_&]:px-3 sm:px-6 h-14 flex items-center justify-between gap-2 sm:gap-4">
        <Link href="/" className="font-display font-semibold text-lg tracking-tight whitespace-nowrap">
          {/* A narrow phone needs the room for Search, Help and Menu; with "Bigger text" on, so does a wider one. */}
          <span className="hidden min-[420px]:inline max-xl:[.large-text_&]:hidden">Family </span>Album
        </Link>
        <nav className="hidden lg:flex items-center gap-0.5 text-sm min-w-0" aria-label="Main">
          <SearchBox className="w-36 xl:w-44 mr-1" />
          {[...inBar, help].map((l) => (
            <BarLink key={l.href} href={l.href} className={barLink}>
              {l.label}
            </BarLink>
          ))}
          {note()}
          {signedIn && <MoreMenu links={inMore} signOut account={{ label: viewer.user.name ?? viewer.user.email, title: `${viewer.user.email} · your account` }} />}
          <UserMenu viewer={viewer} />
        </nav>
        <div className="flex items-center gap-1 lg:hidden text-sm">
          {note(phoneTight)}
          {signedIn && (
            <BarLink href="/search" className={`${barLink} ${phoneTight} inline-flex items-center gap-1 min-h-12`} testId="nav-search">
              <svg className={narrowNoIcon} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <circle cx="11" cy="11" r="7" />
                <path d="M20 20l-3.5-3.5" />
              </svg>
              Search
            </BarLink>
          )}
          <BarLink href="/guide" className={`${barLink} ${phoneTight} inline-flex items-center min-h-12`} testId="nav-help">
            Help
          </BarLink>
          <MobileNav iconClassName={narrowNoIcon} links={all} signedIn={signedIn} name={signedIn ? (viewer.user.name ?? viewer.user.email) : null} />
        </div>
      </div>
      {signedIn && <RejudgeNotice />}
    </header>
  );
}
