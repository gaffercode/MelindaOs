import { apiBoundary } from "@/lib/director/director-api";
import { listAgentApprovals } from "@/lib/mcp/approval-review-api";
import { guard } from "@/lib/access/guard";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const GET = guard(async (request: Request) => apiBoundary(async () => listAgentApprovals(request)));
