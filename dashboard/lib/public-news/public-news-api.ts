import { requirePermission } from "../access/access-api";
import { clientAddress, DirectorApiError, jsonResponse, objectBody, rateLimit, readBoundedJson, requireConfiguration } from "../director/director-api";
import { protectedDirectorMode } from "../director/director-auth";
import { DirectorStoreError } from "../director/director-store";
import { logError } from "../log";
import { parsePublicNewsContent, parsePublicNewsFeed, PublicNewsValidationError, slugFromTitle, type PublicNewsContent } from "./public-news-contract";
import { addressBucket, patientDataFindings, possibleNames } from "./public-news-privacy";
import {
  createPublicNews,
  getPublicNews,
  listPublicNews,
  listPublishedPublicNews,
  publishPublicNews,
  PublicNewsSlugTakenError,
  updatePublicNews,
  withdrawPublicNews,
} from "./public-news-store";

const PERMISSION = "news.publish" as const;
const BODY_LIMIT = 65_536;
const NOT_FOUND = "Berita tidak ditemukan.";
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function newsId(value: string): string {
  if (!ID.test(value)) throw new DirectorApiError(400, "ID berita tidak valid.");
  return value;
}

/** Public news must never carry patient data: refuse the text before it is stored or published, and say where. */
function refusePatientData(content: PublicNewsContent, before: "menyimpan" | "menerbitkan"): void {
  const found = patientDataFindings(content);
  if (found.length > 0) throw new DirectorApiError(400, `Berita memuat ${found.join(", ")}. Hapus data pasien sebelum ${before}.`);
}

/** Phrases staff confirmed are not a patient; checked against what the server finds itself. */
function confirmedNamesOf(value: unknown): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > 20 || !value.every((phrase) => typeof phrase === "string" && phrase.length <= 120)) {
    throw new DirectorApiError(400, "Format permintaan tidak valid.");
  }
  return value;
}

/**
 * The phrases that may name a person, once staff confirmed exactly those (what the event log
 * records), or a 409 that lists them. The phrases go back to the signed-in editor only; they are
 * never logged. A client's phrases are never stored: only what the server found.
 */
function confirmedPhrases(content: PublicNewsContent, confirmed: string[]): { found: string[] } | { ask: Response } {
  const found = possibleNames(content);
  if (found.length === 0 || (found.length === confirmed.length && found.every((phrase) => confirmed.includes(phrase)))) return { found };
  const quoted = found.map((phrase) => `"${phrase}"`).join(", ");
  return { ask: jsonResponse({ error: `Teks ini menyebut orang: ${quoted}. Pastikan bukan pasien atau keluarga pasien, lalu konfirmasi.`, confirmNames: found }, 409) };
}

/** The form's five fields, plus the confirmed phrases. Version 1 takes no image from the form: the stored item always has `image: null`. */
async function contentFrom(request: Request): Promise<{ content: PublicNewsContent; confirmedNames: string[] }> {
  const { confirmedNames, ...fields } = objectBody(await readBoundedJson(request, BODY_LIMIT), ["category", "title", "summary", "highlights", "paragraphs"], ["confirmedNames"]);
  let content: PublicNewsContent;
  try {
    content = parsePublicNewsContent({ ...fields, image: null });
  } catch (error) {
    if (error instanceof PublicNewsValidationError) throw new DirectorApiError(400, "Isi berita belum lengkap atau terlalu panjang.");
    throw error;
  }
  refusePatientData(content, "menyimpan");
  return { content, confirmedNames: confirmedNamesOf(confirmedNames) };
}

/** The store's own refusals, said in terms of news instead of the report wording of `DirectorStoreError`. */
async function stored<T>(pending: Promise<T>): Promise<T> {
  try {
    return await pending;
  } catch (error) {
    if (error instanceof DirectorStoreError && error.code === "not_found") throw new DirectorApiError(404, NOT_FOUND);
    if (error instanceof DirectorStoreError && error.code === "invalid_state") throw new DirectorApiError(409, "Status berita sudah berubah. Muat ulang halaman.");
    throw error;
  }
}

/**
 * `GET /api/public/news` — the hospital website's server reads this; contract public-news v1.
 * No session and no same-origin check (the caller is a server, not a browser here): it is rate
 * limited per address (per /64 for IPv6), never cached on this side, and sends only what passes
 * its own contract.
 */
export async function publicNewsFeed(request: Request): Promise<Response> {
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex, nofollow" };
  const generatedAt = new Date().toISOString();
  if (!protectedDirectorMode()) return jsonResponse({ schemaVersion: 1, generatedAt, items: [] }, 200, headers);
  const config = requireConfiguration();
  await rateLimit(config, `public-news-ip:${addressBucket(clientAddress(request))}`, 60, 60);
  const items = await listPublishedPublicNews(config);
  try {
    return jsonResponse(parsePublicNewsFeed({ schemaVersion: 1, generatedAt, items }), 200, headers);
  } catch (error) {
    logError("public_news_feed_invalid", error);
    throw new DirectorApiError(503, "Berita belum tersedia. Coba lagi nanti.");
  }
}

/** `GET /api/director/public-news` — every item in every status, for the editor page. */
export async function listPublicNewsForStaff(request: Request): Promise<Response> {
  const { config } = await requirePermission(request, PERMISSION);
  return jsonResponse({ items: await listPublicNews(config) });
}

/** `POST /api/director/public-news` — a new draft. The slug comes from the title and never changes. */
export async function createPublicNewsDraft(request: Request): Promise<Response> {
  const { config, reviewerId } = await requirePermission(request, PERMISSION, true);
  const { content, confirmedNames } = await contentFrom(request);
  const slug = slugFromTitle(content.title);
  if (slug.length < 3) throw new DirectorApiError(400, "Judul terlalu pendek untuk dijadikan alamat berita.");
  const confirmation = confirmedPhrases(content, confirmedNames);
  if ("ask" in confirmation) return confirmation.ask;
  try {
    return jsonResponse({ item: await createPublicNews(config, { slug, content, actor: reviewerId, confirmedNames: confirmation.found }) }, 201);
  } catch (error) {
    if (error instanceof PublicNewsSlugTakenError) throw new DirectorApiError(409, "Sudah ada berita dengan judul yang sama. Ubah sedikit judulnya.");
    throw error;
  }
}

/** `PUT /api/director/public-news/[id]` — new content for an item in any status. */
export async function updatePublicNewsDraft(request: Request, id: string): Promise<Response> {
  const { config, reviewerId } = await requirePermission(request, PERMISSION, true);
  const { content, confirmedNames } = await contentFrom(request);
  const target = newsId(id);
  const confirmation = confirmedPhrases(content, confirmedNames);
  if ("ask" in confirmation) return confirmation.ask;
  return jsonResponse({ item: await stored(updatePublicNews(config, { id: target, content, actor: reviewerId, confirmedNames: confirmation.found })) });
}

/** `POST /api/director/public-news/[id]` — publish or withdraw. Publishing scans the stored text once more. */
export async function changePublicNewsStatus(request: Request, id: string): Promise<Response> {
  const { config, reviewerId } = await requirePermission(request, PERMISSION, true);
  const target = { id: newsId(id), actor: reviewerId };
  const { action, confirmedNames: claimed } = objectBody(await readBoundedJson(request, 4096), ["action"], ["confirmedNames"]);
  if (action === "withdraw" && claimed === undefined) return jsonResponse({ item: await stored(withdrawPublicNews(config, target)) });
  if (action !== "publish") throw new DirectorApiError(400, "Tindakan tidak dikenal.");
  const confirmedNames = confirmedNamesOf(claimed);
  const current = await getPublicNews(config, target.id);
  if (!current) throw new DirectorApiError(404, NOT_FOUND);
  refusePatientData(current.content, "menerbitkan");
  const confirmation = confirmedPhrases(current.content, confirmedNames);
  if ("ask" in confirmation) return confirmation.ask;
  return jsonResponse({ item: await stored(publishPublicNews(config, { ...target, confirmedNames: confirmation.found })) });
}
