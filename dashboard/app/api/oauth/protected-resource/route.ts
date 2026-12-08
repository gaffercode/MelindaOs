import { guard } from "@/lib/access/guard";
import { protectedResourceMetadata } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: OAuth protected resource metadata (RFC 9728) for /api/mcp; also served at /.well-known/. */
export const GET = guard(async () => protectedResourceMetadata());
