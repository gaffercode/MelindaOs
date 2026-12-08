import { guard } from "@/lib/access/guard";
import { registerClient } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: dynamic client registration (RFC 7591); only Claude's own callback URLs are accepted. */
export const POST = guard((request: Request) => registerClient(request));
