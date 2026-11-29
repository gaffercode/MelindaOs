import { apiBoundary } from "@/lib/director/director-api";
import { decideAgentApproval } from "@/lib/mcp/approval-review-api";
import { guard } from "@/lib/access/guard";
export const dynamic = "force-dynamic";
export const runtime = "nodejs";
export const POST = guard(async (request: Request, { params }: { params: Promise<{ id: string }> }) => apiBoundary(async () => decideAgentApproval(request, (await params).id)));
