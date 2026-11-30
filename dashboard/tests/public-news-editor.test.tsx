// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { PublicNewsEditor } from "@/components/public-news/public-news-editor";
import type { StoredPublicNews } from "@/lib/public-news/public-news-store";

// Fictional content only.
function news(overrides: Partial<StoredPublicNews> & { id: string; title: string }): StoredPublicNews {
  const { title, ...rest } = overrides;
  return {
    slug: `berita-${overrides.id}`, status: "draf",
    content: { category: "sdm", title, summary: "Ringkasan contoh yang cukup panjang untuk memenuhi batas minimal kontrak.", highlights: ["Sorotan contoh."], paragraphs: ["Paragraf contoh."], image: null },
    createdBy: "staf-contoh", createdAt: "2026-11-30T03:00:00.000Z", updatedBy: "staf-contoh", updatedAt: "2026-11-30T03:00:00.000Z",
    publishedBy: null, publishedAt: null, withdrawnBy: null, withdrawnAt: null, ...rest,
  };
}
const draft = news({ id: "00000000-0000-4000-8000-0000000000c1", title: "Dokter contoh bergabung", updatedAt: "2026-11-30T05:00:00.000Z" });
const live = news({ id: "00000000-0000-4000-8000-0000000000c2", title: "Kelas ibu hamil contoh", status: "terbit", publishedAt: "2026-11-29T02:00:00.000Z", updatedAt: "2026-11-29T02:00:00.000Z" });

type Call = { url: string; method: string; headers: Record<string, string>; body: unknown };
let calls: Call[];
let answer: { status: number; body: unknown };
/** Answers used once each, in order, before `answer`. */
let queue: { status: number; body: unknown }[];
let confirmAnswer: boolean;
let confirmTexts: string[];

beforeEach(() => {
  calls = []; answer = { status: 200, body: {} }; queue = []; confirmAnswer = true; confirmTexts = [];
  vi.spyOn(window, "confirm").mockImplementation((text?: string) => { confirmTexts.push(text ?? ""); return confirmAnswer; });
  vi.stubGlobal("fetch", async (input: string, init: RequestInit = {}) => {
    if (String(input).endsWith("/session")) return Response.json({ csrfToken: "csrf-uji" });
    calls.push({ url: String(input), method: init.method ?? "GET", headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
    const next = queue.shift() ?? answer;
    return Response.json(next.body, { status: next.status });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const renderEditor = (unavailable = "") => render(<PublicNewsEditor initial={[live, draft]} unavailable={unavailable} />);
const fill = (label: string, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe("public news editor", () => {
  it("lists every item with its status in words, newest change first", () => {
    renderEditor();
    const rows = screen.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain("Dokter contoh bergabung");
    expect(rows[0].textContent).toContain("Draf");
    expect(rows[1].textContent).toContain("Terbit");
    expect(rows[1].textContent).toContain("SDM dan dokter");
  });

  it("saves a new draft with highlights split by line and paragraphs split by blank line", async () => {
    renderEditor();
    fill("Kategori", "kesehatan");
    fill("Judul", "  Jadwal imunisasi contoh  ");
    fill("Ringkasan", "Ringkasan contoh tentang jadwal imunisasi yang cukup panjang.");
    fill("Sorotan", "Sorotan satu\n\n  Sorotan dua  \n");
    fill("Isi berita", "Paragraf pertama\nmasih paragraf pertama.\n\n\nParagraf kedua.\n");
    answer = { status: 201, body: { item: news({ id: "00000000-0000-4000-8000-0000000000c3", title: "Jadwal imunisasi contoh", updatedAt: "2026-11-30T06:00:00.000Z" }) } };
    fireEvent.click(screen.getByRole("button", { name: "Simpan draf" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: "/api/director/public-news", method: "POST" });
    expect(calls[0].headers["X-CSRF-Token"]).toBe("csrf-uji");
    expect(calls[0].body).toEqual({
      category: "kesehatan",
      title: "Jadwal imunisasi contoh",
      summary: "Ringkasan contoh tentang jadwal imunisasi yang cukup panjang.",
      highlights: ["Sorotan satu", "Sorotan dua"],
      paragraphs: ["Paragraf pertama masih paragraf pertama.", "Paragraf kedua."],
    });
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
    expect(screen.getAllByRole("listitem")[0].textContent).toContain("Jadwal imunisasi contoh");
  });

  it("saves an edit of an existing item with PUT", async () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: /Dokter contoh bergabung/ }));
    fill("Judul", "Dokter contoh mulai praktik");
    answer = { status: 200, body: { item: { ...draft, content: { ...draft.content, title: "Dokter contoh mulai praktik" } } } };
    fireEvent.click(screen.getByRole("button", { name: "Simpan draf" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: `/api/director/public-news/${draft.id}`, method: "PUT" });
  });

  it("publishes only after the confirmation is accepted", async () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: /Dokter contoh bergabung/ }));
    confirmAnswer = false;
    fireEvent.click(screen.getByRole("button", { name: "Terbitkan" }));
    expect(confirmTexts).toEqual(["Berita ini akan tampil di melinda.co.id dalam beberapa menit. Lanjutkan?"]);
    await Promise.resolve();
    expect(calls).toHaveLength(0);

    confirmAnswer = true;
    answer = { status: 200, body: { item: { ...draft, status: "terbit", publishedAt: "2026-11-30T07:00:00.000Z" } } };
    fireEvent.click(screen.getByRole("button", { name: "Terbitkan" }));
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: `/api/director/public-news/${draft.id}`, method: "POST", body: { action: "publish" } });
    expect(calls[0].headers["X-CSRF-Token"]).toBe("csrf-uji");
    await waitFor(() => expect(screen.getAllByRole("listitem")[0].textContent).toContain("Terbit"));
  });

  it("does not offer to publish while the form has unsaved changes", () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: /Dokter contoh bergabung/ }));
    fill("Judul", "Judul yang belum disimpan");
    expect((screen.getByRole("button", { name: "Terbitkan" }) as HTMLButtonElement).disabled).toBe(true);
  });

  it("offers withdrawal only for a published item and asks first", async () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: /Dokter contoh bergabung/ }));
    expect(screen.queryByRole("button", { name: "Tarik dari website" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: /Kelas ibu hamil contoh/ }));
    expect(screen.queryByRole("button", { name: "Terbitkan" })).toBeNull();
    answer = { status: 200, body: { item: { ...live, status: "ditarik", withdrawnAt: "2026-11-30T07:00:00.000Z" } } };
    fireEvent.click(screen.getByRole("button", { name: "Tarik dari website" }));
    expect(confirmTexts).toEqual(["Berita ini akan hilang dari melinda.co.id dalam beberapa menit. Lanjutkan?"]);
    await waitFor(() => expect(calls).toHaveLength(1));
    expect(calls[0]).toMatchObject({ url: `/api/director/public-news/${live.id}`, method: "POST", body: { action: "withdraw" } });
    await waitFor(() => expect(screen.getAllByRole("listitem")[1].textContent).toContain("Ditarik"));
  });

  it("shows the server's message when a save is refused", async () => {
    renderEditor();
    fill("Judul", "Judul contoh berita");
    answer = { status: 400, body: { error: "Berita memuat nama pasien. Hapus data pasien sebelum menyimpan." } };
    fireEvent.click(screen.getByRole("button", { name: "Simpan draf" }));
    expect((await screen.findByRole("alert")).textContent).toBe("Berita memuat nama pasien. Hapus data pasien sebelum menyimpan.");
    expect(screen.getAllByRole("listitem")).toHaveLength(2);
  });

  it("asks about each possible name the server found and saves again with exactly those phrases", async () => {
    renderEditor();
    fill("Judul", "Kabar contoh dari ruang bersalin");
    const ask = { error: "Teks ini menyebut orang: \"Ibu Contoh\". Pastikan bukan pasien atau keluarga pasien, lalu konfirmasi.", confirmNames: ["Ibu Contoh"] };
    queue = [{ status: 409, body: ask }];
    answer = { status: 201, body: { item: news({ id: "00000000-0000-4000-8000-0000000000c4", title: "Kabar contoh dari ruang bersalin", updatedAt: "2026-11-30T08:00:00.000Z" }) } };
    fireEvent.click(screen.getByRole("button", { name: "Simpan draf" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(confirmTexts).toEqual([`${ask.error} Lanjutkan?`]);
    expect(calls[0].body).not.toHaveProperty("confirmedNames");
    expect(calls[1].body).toMatchObject({ title: "Kabar contoh dari ruang bersalin", confirmedNames: ["Ibu Contoh"] });
    await waitFor(() => expect(screen.getAllByRole("listitem")).toHaveLength(3));
  });

  it("stops and shows the question when the possible name is not confirmed", async () => {
    renderEditor();
    fill("Judul", "Kabar contoh dari ruang bersalin");
    confirmAnswer = false;
    answer = { status: 409, body: { error: "Teks ini menyebut orang: \"Ibu Contoh\". Pastikan bukan pasien atau keluarga pasien, lalu konfirmasi.", confirmNames: ["Ibu Contoh"] } };
    fireEvent.click(screen.getByRole("button", { name: "Simpan draf" }));
    expect((await screen.findByRole("alert")).textContent).toContain("Ibu Contoh");
    expect(calls).toHaveLength(1);
  });

  it("asks about possible names on publish too and sends the confirmed phrases with the action", async () => {
    renderEditor();
    fireEvent.click(screen.getByRole("button", { name: /Dokter contoh bergabung/ }));
    queue = [{ status: 409, body: { error: "Teks ini menyebut orang: \"Sdr. Contoh\". Pastikan bukan pasien atau keluarga pasien, lalu konfirmasi.", confirmNames: ["Sdr. Contoh"] } }];
    answer = { status: 200, body: { item: { ...draft, status: "terbit", publishedAt: "2026-11-30T07:00:00.000Z" } } };
    fireEvent.click(screen.getByRole("button", { name: "Terbitkan" }));
    await waitFor(() => expect(calls).toHaveLength(2));
    expect(confirmTexts).toHaveLength(2);
    expect(calls[1].body).toEqual({ action: "publish", confirmedNames: ["Sdr. Contoh"] });
  });

  it("always shows the patient-data note above the form", () => {
    renderEditor();
    expect(screen.getByText("Jangan menulis nama pasien, NIK, nomor rekam medis atau tanggal lahir pasien.")).toBeTruthy();
  });

  it("shows only the reason when the store is unavailable", () => {
    renderEditor("Berita website belum tersedia.");
    expect(screen.getByText("Berita website belum tersedia.")).toBeTruthy();
    expect(screen.queryByLabelText("Judul")).toBeNull();
    expect(screen.queryByRole("button", { name: "Simpan draf" })).toBeNull();
  });
});
