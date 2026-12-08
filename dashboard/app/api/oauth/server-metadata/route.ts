import { guard } from "@/lib/access/guard";
import { authorizationServerMetadata } from "@/lib/mcp/oauth";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** Public by design: OAuth authorization server metadata (RFC 8414); served at /.well-known/oauth-authorization-server. */
export const GET = guard(async () => authorizationServerMetadata());
