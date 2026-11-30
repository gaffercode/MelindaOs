import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { POST as accountLogin } from "@/app/api/access/session/route";
import { GET as listNews, POST as createNews } from "@/app/api/director/public-news/route";
import { POST as changeStatus, PUT as updateNews } from "@/app/api/director/public-news/[id]/route";
import { POST as directorLogin } from "@/app/api/director/session/route";
import { ACCESS_FIXTURES, DIRECTOR_FIXTURE_PASSCODE } from "./fixtures/access-accounts";
import { createAccessFakeFetch } from "./helpers/access-fake-store";
import { ACCESS_TEST_ORIGIN, stubAccessEnv } from "./helpers/access-test-env";

// Fictional content only.
const content = {
  category: "sdm",
  title: "Dokter contoh bergabung di poli contoh",
  summary: "Rumah sakit contoh menyambut dokter contoh yang mulai melayani pasien di poli contoh pekan ini.",
  highlights: ["Praktik contoh setiap hari kerja."],
  paragraphs: ["Paragraf contoh untuk pengujian."],
};
const slug = "dokter-contoh-bergabung-di-poli-contoh";
const newsId = "00000000-0000-4000-8000-0000000000a1";
const BASE = `${ACCESS_TEST_ORIGIN}/api/director/public-news`;
const account = (role: string) => ACCESS_FIXTURES.find((entry) => entry.role === role)!;

type Row = Record<string, unknown>;
const row = (overrides: Row = {}): Row => ({
  id: newsId, slug, status: "draf", payload: { ...content, image: null },
  createdBy: "director", createdAt: "2026-11-30T03:00:00Z", updatedBy: "director", updatedAt: "2026-11-30T03:00:00Z",
  publishedBy: null, publishedAt: null, withdrawnBy: null, withdrawnAt: null, ...overrides,
});

let commands: { command: string; args: Record<string, unknown> }[];
/** What `get` answers; `null` is an unknown id. */
let storedRow: Row | null;
/** When set, every write command answers this store error code. */
let errorCode: string | null;

beforeEach(() => {
  commands = []; storedRow = row(); errorCode = null;
  stubAccessEnv();
  const fake = createAccessFakeFetch();
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    if (!String(input).endsWith("/rpc/melinda_public_news")) return fake.fetch(input, init);
    const { command = "", args = {} } = JSON.parse(String(init.body)) as { command?: string; args?: Record<string, unknown> };
    commands.push({ command, args });
    if (command === "list") return Response.json({ items: [row()] });
    if (command === "get") return Response.json({ news: storedRow });
    if (errorCode) return Response.json({ errorCode });
    if (command === "create") return Response.json({ news: row({ slug: args.slug, payload: args.payload, createdBy: args.actor }) });
    if (command === "update") return Response.json({ news: row({ payload: args.payload, updatedBy: args.actor }) });
    if (command === "publish") return Response.json({ news: row({ status: "terbit", publishedBy: args.actor, publishedAt: "2026-11-30T04:00:00Z" }) });
    return Response.json({ news: row({ status: "ditarik", withdrawnBy: args.actor, withdrawnAt: "2026-11-30T05:00:00Z" }) });
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

const sent = (command: string) => commands.filter((entry) => entry.command === command);
const login = (path: string, body: unknown) => new Request(`${ACCESS_TEST_ORIGIN}${path}`, { method: "POST", headers: { Origin: ACCESS_TEST_ORIGIN, "Content-Type": "application/json" }, body: JSON.stringify(body) });
async function signIn(role?: string): Promise<Record<string, string>> {
  const response = role
    ? await accountLogin(login("/api/access/session", { email: account(role).email, password: account(role).password }))
    : await directorLogin(login("/api/director/session", { passcode: DIRECTOR_FIXTURE_PASSCODE }));
  expect(response.status).toBe(200);
  const { csrfToken } = (await response.json()) as { csrfToken: string };
  return { Cookie: response.headers.get("set-cookie")!.split(";")[0], "X-CSRF-Token": csrfToken };
}
const send = (method: string, url: string, body: unknown, headers: Record<string, string>) =>
  new Request(url, { method, headers: { Origin: ACCESS_TEST_ORIGIN, "Content-Type": "application/json", ...headers }, body: JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const list = (headers: Record<string, string>) => listNews(new Request(BASE, { headers }));
const create = (body: unknown, headers: Record<string, string>) => createNews(send("POST", BASE, body, headers));
const update = (id: string, body: unknown, headers: Record<string, string>) => updateNews(send("PUT", `${BASE}/${id}`, body, headers), params(id));
const change = (id: string, body: unknown, headers: Record<string, string>) => changeStatus(send("POST", `${BASE}/${id}`, body, headers), params(id));
const errorOf = async (response: Response) => ((await response.json()) as { error: string }).error;

describe("who may use the public news routes", () => {
  it("answers 401 without a session and sends nothing to the store", async () => {
    expect((await list({})).status).toBe(401);
    expect((await create(content, {})).status).toBe(401);
    expect(sent("list")).toHaveLength(0);
    expect(sent("create")).toHaveLength(0);
  });

  it("answers 403 on all four handlers for a role without news.publish", async () => {
    const headers = await signIn("STAFF_FINANCE");
    expect((await list(headers)).status).toBe(403);
    expect((await create(content, headers)).status).toBe(403);
    expect((await update(newsId, content, headers)).status).toBe(403);
    expect((await change(newsId, { action: "publish" }, headers)).status).toBe(403);
    expect(commands).toHaveLength(0);
  });

  it.each(["STAFF_SUPPORT", "STAFF_HR", "VICE_DIRECTOR"])("lets %s list and create, and stores the account id as actor", async (role) => {
    const headers = await signIn(role);
    const listed = await list(headers);
    expect(listed.status).toBe(200);
    expect(((await listed.json()) as { items: Row[] }).items).toHaveLength(1);
    expect((await create(content, headers)).status).toBe(201);
    expect(sent("create")[0].args.actor).toMatch(/^00000000-0000-4000-8000-00000000000\d$/);
  });

  it("refuses a write without the CSRF token", async () => {
    const { Cookie } = await signIn();
    expect((await create(content, { Cookie })).status).toBe(403);
    expect((await change(newsId, { action: "publish" }, { Cookie })).status).toBe(403);
    expect(commands).toHaveLength(0);
  });
});

describe("POST /api/director/public-news (create a draft)", () => {
  it("stores a draft with the slug of its title, no image, and the signed-in actor", async () => {
    const response = await create(content, await signIn());
    expect(response.status).toBe(201);
    expect(((await response.json()) as { item: Row }).item).toMatchObject({ slug, status: "draf" });
    expect(sent("create")[0].args).toEqual({ slug, payload: { ...content, image: null }, actor: "director", confirmedNames: [] });
  });

  it("answers 409 when another item already has the same title", async () => {
    errorCode = "slug_taken";
    const response = await create(content, await signIn());
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toBe("Sudah ada berita dengan judul yang sama. Ubah sedikit judulnya.");
  });

  it.each([
    ["a patient name", "Ny. Contoh Pasien dirawat di ruang contoh.", "nama pasien"],
    ["a 16-digit number", "Nomor contoh 0000 1111 2222 3333 tercatat di formulir.", "NIK"],
  ])("refuses %s and stores nothing", async (_label, paragraph, label) => {
    const response = await create({ ...content, paragraphs: [paragraph] }, await signIn());
    expect(response.status).toBe(400);
    const message = await errorOf(response);
    expect(message).toContain(`${label} (Paragraf 1)`);
    expect(message).toMatch(/^Berita memuat .+\. Hapus data pasien sebelum menyimpan\.$/);
    expect(sent("create")).toHaveLength(0);
  });

  it("refuses an image key, content outside the contract, a title with no usable slug, and an oversized body", async () => {
    const headers = await signIn();
    expect((await create({ ...content, image: null }, headers)).status).toBe(400);
    const short = await create({ ...content, summary: "Terlalu pendek." }, headers);
    expect(short.status).toBe(400);
    expect(await errorOf(short)).toBe("Isi berita belum lengkap atau terlalu panjang.");
    const noSlug = await create({ ...content, title: "?? !! ?? !! ??" }, headers);
    expect(noSlug.status).toBe(400);
    expect(await errorOf(noSlug)).toBe("Judul terlalu pendek untuk dijadikan alamat berita.");
    expect((await create({ ...content, paragraphs: ["x".repeat(66_000)] }, headers)).status).toBe(413);
    expect(sent("create")).toHaveLength(0);
  });
});

describe("PUT and POST /api/director/public-news/[id]", () => {
  it("sends update with the new content and the actor", async () => {
    const edited = { ...content, category: "kesehatan" };
    const response = await update(newsId, edited, await signIn());
    expect(response.status).toBe(200);
    expect(sent("update")[0].args).toEqual({ id: newsId, payload: { ...edited, image: null }, actor: "director", confirmedNames: [] });
  });

  it("refuses an update that names a patient", async () => {
    const response = await update(newsId, { ...content, summary: `${content.summary} Tn. Contoh hadir.` }, await signIn());
    expect(response.status).toBe(400);
    expect(sent("update")).toHaveLength(0);
  });

  it("publishes after reading and scanning the stored item, and withdraws", async () => {
    const headers = await signIn();
    const published = await change(newsId, { action: "publish" }, headers);
    expect(published.status).toBe(200);
    expect(((await published.json()) as { item: Row }).item).toMatchObject({ status: "terbit" });
    expect(commands.map((entry) => entry.command)).toEqual(["get", "publish"]);
    expect(sent("publish")[0].args).toEqual({ id: newsId, actor: "director", confirmedNames: [] });
    expect((await change(newsId, { action: "withdraw" }, headers)).status).toBe(200);
    expect(sent("withdraw")[0].args).toEqual({ id: newsId, actor: "director" });
  });

  it("does not publish a stored item that names a patient", async () => {
    storedRow = row({ payload: { ...content, image: null, paragraphs: ["By. Contoh lahir di ruang contoh."] } });
    const response = await change(newsId, { action: "publish" }, await signIn());
    expect(response.status).toBe(400);
    expect(await errorOf(response)).toBe("Berita memuat nama pasien (Paragraf 1). Hapus data pasien sebelum menerbitkan.");
    expect(sent("publish")).toHaveLength(0);
  });

  it("answers 404 for an unknown id on publish, update and withdraw", async () => {
    const headers = await signIn();
    storedRow = null;
    const missing = await change(newsId, { action: "publish" }, headers);
    expect(missing.status).toBe(404);
    expect(await errorOf(missing)).toBe("Berita tidak ditemukan.");
    expect(sent("publish")).toHaveLength(0);
    errorCode = "not_found";
    for (const response of [await update(newsId, content, headers), await change(newsId, { action: "withdraw" }, headers)]) {
      expect(response.status).toBe(404);
      expect(await errorOf(response)).toBe("Berita tidak ditemukan.");
    }
  });

  it("answers 409 when the status no longer allows the change", async () => {
    errorCode = "invalid_state";
    const response = await change(newsId, { action: "withdraw" }, await signIn());
    expect(response.status).toBe(409);
    expect(await errorOf(response)).toBe("Status berita sudah berubah. Muat ulang halaman.");
  });

  it("answers 400 for a malformed id or an unknown action", async () => {
    const headers = await signIn();
    expect((await update("bukan-id", content, headers)).status).toBe(400);
    expect((await change("bukan-id", { action: "publish" }, headers)).status).toBe(400);
    expect((await change(newsId, { action: "delete" }, headers)).status).toBe(400);
    expect((await change(newsId, { action: "publish", extra: true }, headers)).status).toBe(400);
    expect(commands).toHaveLength(0);
  });
});

describe("a possible name needs a confirmation that names it", () => {
  const named = { ...content, paragraphs: ["Ibu Contoh Pasien melahirkan bayi kembar di ruang contoh."] };
  const ask = { error: "Teks ini menyebut orang: \"Ibu Contoh Pasien\". Pastikan bukan pasien atau keluarga pasien, lalu konfirmasi.", confirmNames: ["Ibu Contoh Pasien"] };

  it("answers 409 with the phrases and stores nothing, then stores with the confirmed phrases", async () => {
    const headers = await signIn();
    const first = await create(named, headers);
    expect(first.status).toBe(409);
    expect(await first.json()).toEqual(ask);
    expect(sent("create")).toHaveLength(0);
    const second = await create({ ...named, confirmedNames: ["Ibu Contoh Pasien"] }, headers);
    expect(second.status).toBe(201);
    expect(sent("create")[0].args.confirmedNames).toEqual(["Ibu Contoh Pasien"]);
  });

  it("asks again when the confirmed phrases are not exactly the ones found", async () => {
    const headers = await signIn();
    for (const confirmedNames of [[], ["Ibu Contoh"], ["Ibu Contoh Pasien", "Sdr. Lain"]]) {
      const response = await update(newsId, { ...named, confirmedNames }, headers);
      expect(response.status).toBe(409);
    }
    expect(sent("update")).toHaveLength(0);
  });

  it("records what the server found, never phrases the client adds on its own", async () => {
    const response = await create({ ...content, confirmedNames: ["Teks bebas dari klien"] }, await signIn());
    expect(response.status).toBe(201);
    expect(sent("create")[0].args.confirmedNames).toEqual([]);
  });

  it("refuses a malformed confirmation", async () => {
    const headers = await signIn();
    for (const confirmedNames of ["Ibu Contoh Pasien", [7], Array.from({ length: 21 }, (_, index) => `Ibu Contoh ${index}`), ["x".repeat(121)]]) {
      expect((await create({ ...named, confirmedNames }, headers)).status).toBe(400);
    }
    expect(sent("create")).toHaveLength(0);
  });

  it("never lets a confirmation pass a patient identifier", async () => {
    const response = await create({ ...content, paragraphs: ["Ny. Contoh dirawat."], confirmedNames: ["Ny. Contoh"] }, await signIn());
    expect(response.status).toBe(400);
    expect(sent("create")).toHaveLength(0);
  });

  it("asks again on publish, against the stored text", async () => {
    storedRow = row({ payload: { ...named, image: null } });
    const headers = await signIn();
    const first = await change(newsId, { action: "publish" }, headers);
    expect(first.status).toBe(409);
    expect(((await first.json()) as { confirmNames: string[] }).confirmNames).toEqual(["Ibu Contoh Pasien"]);
    expect(sent("publish")).toHaveLength(0);
    const second = await change(newsId, { action: "publish", confirmedNames: ["Ibu Contoh Pasien"] }, headers);
    expect(second.status).toBe(200);
    expect(sent("publish")[0].args).toEqual({ id: newsId, actor: "director", confirmedNames: ["Ibu Contoh Pasien"] });
  });
});
