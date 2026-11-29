"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { longDate, wibDate, wibTime } from "@/lib/director/director-data";
import type { ApprovalView } from "@/lib/mcp/approval-review-api";
import { sessionResponse } from "@/lib/client-api";
import { LoadingState } from "../loading-state";

const UNAVAILABLE = "Persetujuan agent belum tersedia.";

function when(value: string): string {
  return `${longDate(wibDate(new Date(value)))} · ${wibTime(value)}`;
}
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function toView(value: unknown): ApprovalView | null {
  if (!isRecord(value)) return null;
  const { id, requester, tool, resource, summary, status, expiresAt, createdAt } = value;
  if ([id, requester, tool, resource, summary, status, expiresAt, createdAt].some((field) => typeof field !== "string")) return null;
  // Without the arguments the Director cannot see what would run, so such a row is not shown as approvable.
  if (!isRecord(value.args)) return null;
  return value as ApprovalView;
}
async function failure(response: Response): Promise<Error> {
  if (response.status === 401) window.location.assign(new URL("/director-login?returnTo=%2Fdirector-review", window.location.origin));
  const body: unknown = await response.json().catch(() => null);
  return new Error(isRecord(body) && typeof body.error === "string" && body.error ? body.error : UNAVAILABLE);
}
async function load(signal?: AbortSignal): Promise<{ csrf: string; pending: ApprovalView[] }> {
  const session = await sessionResponse(signal);
  if (!session.ok) throw await failure(session);
  const sessionBody: unknown = await session.json().catch(() => null);
  if (!isRecord(sessionBody) || typeof sessionBody.csrfToken !== "string") throw new Error(UNAVAILABLE);
  const response = await fetch("/api/director/agent-approvals?status=pending", { cache: "no-store", signal });
  if (!response.ok) throw await failure(response);
  const body: unknown = await response.json().catch(() => null);
  if (!isRecord(body) || !Array.isArray(body.approvals)) throw new Error(UNAVAILABLE);
  const pending = body.approvals.map(toView);
  if (pending.some((item) => item === null)) throw new Error(UNAVAILABLE);
  return { csrf: sessionBody.csrfToken, pending: pending as ApprovalView[] };
}

/** Tool writes requested by agent tokens wait here; nothing runs until the Director approves, and each approval runs once. */
export function AgentApprovalReview() {
  const [csrf, setCsrf] = useState(""), [pending, setPending] = useState<ApprovalView[]>([]);
  const [loading, setLoading] = useState(true), [busy, setBusy] = useState(false), [error, setError] = useState(""), [message, setMessage] = useState("");
  const inFlight = useRef(false);
  const apply = useCallback((data: Awaited<ReturnType<typeof load>>) => { setCsrf(data.csrf); setPending(data.pending); }, []);
  async function reload() {
    setLoading(true);
    try { apply(await load()); } catch (caught) { setError(caught instanceof Error ? caught.message : UNAVAILABLE); } finally { setLoading(false); }
  }
  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then((data) => { if (!controller.signal.aborted) apply(data); })
      .catch((caught: unknown) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : UNAVAILABLE); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [apply]);
  async function decide(id: string, decision: "approved" | "rejected") {
    if (inFlight.current) return;
    inFlight.current = true; setBusy(true); setError(""); setMessage("");
    try {
      const response = await fetch(`/api/director/agent-approvals/${encodeURIComponent(id)}`, { method: "POST", headers: { "Content-Type": "application/json", "X-CSRF-Token": csrf }, body: JSON.stringify({ decision }) });
      if (!response.ok) throw await failure(response);
      setMessage(decision === "approved" ? "Disetujui. Agent dapat menjalankan permintaan ini satu kali dengan approval_id yang sama." : "Ditolak. Permintaan ini tidak akan dijalankan.");
      await reload();
    } catch (caught) { setError(caught instanceof Error ? caught.message : UNAVAILABLE); await reload(); }
    finally { inFlight.current = false; setBusy(false); }
  }
  return <section className="director-review-preview" aria-label="Persetujuan agent">
    <h2>Persetujuan agent</h2>
    <p className="director-notice">Permintaan tulis dari token agent menunggu di sini. Setujui hanya jika tool, sumber daya, dan seluruh argumennya sesuai; teks di argumen ditulis oleh agent, bukan oleh sistem; satu persetujuan berlaku untuk satu permintaan dan satu kali jalan.</p>
    {error && <p role="alert" className="director-notice director-error">{error}</p>}{message && <p role="status" className="director-notice">{message}</p>}
    <button type="button" className="button-secondary" disabled={loading || busy} onClick={() => { setError(""); setMessage(""); void reload(); }}>Muat ulang permintaan</button>
    {loading ? <p className="director-empty"><LoadingState label="Memuat permintaan" /></p> : pending.length ? <ul className="director-list">{pending.map((item) => <li key={item.id}>
      <strong>{item.tool} · {item.resource}</strong>
      {(item.epoch ?? 0) > 0 && <p role="note" className="director-notice director-error">Diajukan ulang (ke-{item.epoch}): hasil jalan sebelumnya tidak diketahui, jadi bisa saja sudah tertulis. Periksa hasilnya dulu sebelum menyetujui; {item.tool === "sinkronkan_halaman" || item.tool === "simpan_jadwal" ? "tool ini akan menulis ulang halaman atau jadwal hari itu bila dijalankan lagi." : "tulisan dengan request_id yang sama tidak dibuat dua kali."}</p>}
      <p className="director-note">{item.summary}</p>
      <details className="director-review-diff" open>
        <summary>Argumen lengkap dari agent (inilah yang dijalankan)</summary>
        <pre style={{ maxHeight: "24rem", overflow: "auto", whiteSpace: "pre-wrap" }}>{JSON.stringify(item.args ?? {}, null, 2)}</pre>
      </details>
      <p className="director-note"><span>Peminta: {item.requester}</span> · <small>Diminta {when(item.createdAt)} · berlaku sampai {when(item.expiresAt)}</small></p>
      <div className="director-review-actions"><button className="director-button" type="button" disabled={busy} onClick={() => void decide(item.id, "approved")}>Setujui</button><button className="button-secondary" type="button" disabled={busy} onClick={() => void decide(item.id, "rejected")}>Tolak</button></div>
    </li>)}</ul> : !error && <p className="director-empty">Tidak ada permintaan yang menunggu.</p>}
  </section>;
}
