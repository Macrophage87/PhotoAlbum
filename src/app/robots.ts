import type { MetadataRoute } from "next";

/**
 * Public trips may be indexed; everything that needs a session may not be crawled at all.
 *
 * A secret link's pages (/share/), an invitation (/invite/) and the note form (/note) are deliberately not listed here.
 * A search engine that finds such a link posted somewhere still lists the bare address when robots.txt forbids it to
 * look, since it never gets to read the page's "noindex"; let in, it reads the X-Robots-Tag header those pages are
 * sent (next.config.ts) and the noindex in the page itself, and lists nothing.
 */
export default function robots(): MetadataRoute.Robots {
  return {
    rules: [{ userAgent: "*", allow: ["/", "/trips/"], disallow: ["/auth/", "/admin", "/upload", "/photos/", "/api/"] }],
  };
}
