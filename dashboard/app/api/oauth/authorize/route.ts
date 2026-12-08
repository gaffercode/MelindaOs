import { guard } from "@/lib/access/guard";
import { authorizeGet, authorizePost } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: checks the OAuth request and shows the consent page; it grants nothing (see `authorizeGet`). */
export const GET = guard((request: Request) => authorizeGet(request));
/** The Director's answer: needs the Director session, a same-origin form and the signed request (see `authorizePost`). */
export const POST = guard((request: Request) => authorizePost(request));
