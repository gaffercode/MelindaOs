import { guard } from "@/lib/access/guard";
import { tokenEndpoint } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: OAuth token endpoint for public clients; it trades only a signed, one-use code or refresh token. */
export const POST = guard((request: Request) => tokenEndpoint(request));
