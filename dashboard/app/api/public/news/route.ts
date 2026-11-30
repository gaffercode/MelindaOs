import { guard } from "@/lib/access/guard";
import { publicNewsFeed } from "@/lib/public-news/public-news-api";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: no session, read only, rate limited, published items only (see `publicNewsFeed`). */
export const GET = guard((request: Request) => publicNewsFeed(request));
