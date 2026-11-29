import { requirePermission } from "../access/access-api";
import { DirectorApiError, jsonResponse, objectBody, rateLimit, readBoundedJson } from "../director/director-api";
import { DirectorStoreError } from "../director/director-store";
import { decideApproval, listApprovals, type AgentApproval, type ApprovalStatus } from "./gate";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const STATUSES: readonly ApprovalStatus[] = ["pending", "approved", "rejected", "consumed", "completed", "failed", "expired"];

/** The fields the Director sees; the payload hash binds the request but is not shown as a decision input. */
export type ApprovalView = Pick<AgentApproval, "id" | "requester" | "tool" | "resource" | "summary" | "args" | "epoch" | "status" | "expiresAt" | "decidedBy" | "decidedAt" | "completedAt" | "createdAt">;

function view(approval: AgentApproval): ApprovalView {
  const { id, requester, tool, resource, summary, args, epoch, status, expiresAt, decidedBy, decidedAt, completedAt, createdAt } = approval;
  return { id, requester, tool, resource, summary, args: args ?? {}, epoch: epoch ?? 0, status, expiresAt, decidedBy, decidedAt, completedAt, createdAt };
}

function storeFailure(error: unknown): never {
  if (error instanceof DirectorStoreError) {
    if (error.status === 404) throw new DirectorApiError(404, "Permintaan persetujuan tidak ditemukan.");
    if (error.status === 409) throw new DirectorApiError(409, "Permintaan ini sudah diputuskan.");
    if (error.code === "expired") throw new DirectorApiError(409, "Permintaan ini sudah kedaluwarsa.");
    if (error.code === "self_approval") throw new DirectorApiError(403, "Peminta tidak boleh menyetujui permintaannya sendiri.");
    throw new DirectorApiError(503, "Persetujuan agent belum tersedia.");
  }
  throw error;
}

/** `GET /api/director/agent-approvals?status=pending|...` — newest first, at most 50. */
export async function listAgentApprovals(request: Request): Promise<Response> {
  const { config } = await requirePermission(request, "director.only");
  const status = new URL(request.url).searchParams.get("status") ?? "pending";
  const known = STATUSES.find((candidate) => candidate === status);
  if (!known) throw new DirectorApiError(400, "Status tidak dikenal.");
  const approvals = await listApprovals(config, known).catch(storeFailure);
  if (!Array.isArray(approvals)) throw new DirectorApiError(503, "Persetujuan agent belum tersedia.");
  return jsonResponse({ approvals: approvals.map(view) });
}

/**
 * `POST /api/director/agent-approvals/[id]` — approve or reject. Only the Director's own session decides (CSRF checked);
 * the database refuses self-approval, a second decision and an expired request.
 */
export async function decideAgentApproval(request: Request, id: string): Promise<Response> {
  const { config, reviewerId } = await requirePermission(request, "director.only", true);
  await rateLimit(config, `agent-approval:${reviewerId}`, 60, 60);
  if (!UUID_PATTERN.test(id)) throw new DirectorApiError(404, "Permintaan persetujuan tidak ditemukan.");
  const { decision } = objectBody(await readBoundedJson(request, 1024), ["decision"], []);
  if (decision !== "approved" && decision !== "rejected") throw new DirectorApiError(400, "Format permintaan tidak valid.");
  const { approval } = await decideApproval(config, id, `director:${reviewerId}`, decision).catch(storeFailure);
  return jsonResponse({ approval: view(approval) });
}
