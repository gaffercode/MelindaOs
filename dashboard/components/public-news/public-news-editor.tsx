"use client";

import { useState } from "react";
import { directorCsrfHeaders } from "@/lib/client-api";
import type { PublicNewsCategory } from "@/lib/public-news/public-news-contract";
import type { PublicNewsStatus, StoredPublicNews } from "@/lib/public-news/public-news-store";

const CATEGORY_LABELS: Record<PublicNewsCategory, string> = {
  kesehatan: "Info kesehatan",
  sdm: "SDM dan dokter",
  layanan: "Layanan",
  fasilitas: "Fasilitas",
  pengumuman: "Pengumuman",
};
const CATEGORIES = Object.keys(CATEGORY_LABELS) as PublicNewsCategory[];
const STATUS_LABELS: Record<PublicNewsStatus, string> = { draf: "Draf", terbit: "Terbit", ditarik: "Ditarik" };
const STATUS_CLASSES: Record<PublicNewsStatus, string> = {
  draf: "referral-status",
  terbit: "referral-status referral-status-diterima",
  ditarik: "referral-status referral-status-dihubungi",
};
const API = "/api/director/public-news";

type Form = { category: PublicNewsCategory; title: string; summary: string; highlights: string; body: string };
const EMPTY: Form = { category: "kesehatan", title: "", summary: "", highlights: "", body: "" };

// The contract refuses line breaks and tabs inside a text, so each text becomes one line.
const oneLine = (value: string) => value.replace(/\s+/g, " ").trim();
const linesOf = (value: string) => value.split(/\r?\n/).map(oneLine).filter(Boolean);
const paragraphsOf = (value: string) => value.split(/\r?\n\s*\r?\n/).map(oneLine).filter(Boolean);

function formOf(item: StoredPublicNews): Form {
  const { category, title, summary, highlights, paragraphs } = item.content;
  return { category, title, summary, highlights: highlights.join("\n"), body: paragraphs.join("\n\n") };
}
function contentOf(form: Form) {
  return { category: form.category, title: oneLine(form.title), summary: oneLine(form.summary), highlights: linesOf(form.highlights), paragraphs: paragraphsOf(form.body) };
}
const newestFirst = (rows: StoredPublicNews[]) => rows.slice().sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));

/**
 * Sends one write. When the server finds phrases that may name a person, it answers 409 with
 * `confirmNames`; the editor asks once and, if confirmed, sends again with exactly those phrases.
 */
async function send(url: string, method: "POST" | "PUT", body: Record<string, unknown>): Promise<StoredPublicNews> {
  const response = await fetch(url, { method, headers: { "Content-Type": "application/json", ...(await directorCsrfHeaders()) }, body: JSON.stringify(body) });
  const answer = (await response.json().catch(() => ({}))) as { item?: StoredPublicNews; error?: string; confirmNames?: string[] };
  if (response.status === 409 && answer.confirmNames && !("confirmedNames" in body) && window.confirm(`${answer.error} Lanjutkan?`)) {
    return send(url, method, { ...body, confirmedNames: answer.confirmNames });
  }
  if (!response.ok || !answer.item) throw new Error(answer.error ?? "Berita belum dapat disimpan. Coba lagi.");
  return answer.item;
}

export function PublicNewsEditor({ initial, unavailable }: { initial: StoredPublicNews[]; unavailable: string }) {
  const [rows, setRows] = useState(() => newestFirst(initial));
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const selected = rows.find((row) => row.id === selectedId) ?? null;
  const dirty = selected !== null && JSON.stringify(contentOf(form)) !== JSON.stringify(contentOf(formOf(selected)));
  const set = (patch: Partial<Form>) => setForm((current) => ({ ...current, ...patch }));

  function open(item: StoredPublicNews | null) {
    setSelectedId(item?.id ?? null);
    setForm(item ? formOf(item) : EMPTY);
    setMessage("");
    setError("");
  }

  async function run(request: () => Promise<StoredPublicNews>, done: string) {
    setBusy(true);
    setMessage("");
    setError("");
    try {
      const item = await request();
      setRows((current) => newestFirst([item, ...current.filter((row) => row.id !== item.id)]));
      setSelectedId(item.id);
      setForm(formOf(item));
      setMessage(done);
    } catch (failure) {
      setError((failure as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const save = () => run(() => (selected ? send(`${API}/${selected.id}`, "PUT", contentOf(form)) : send(API, "POST", contentOf(form))), selected?.status === "terbit" ? "Perubahan tersimpan." : "Draf tersimpan.");
  function publish() {
    if (!selected || !window.confirm("Berita ini akan tampil di melinda.co.id dalam beberapa menit. Lanjutkan?")) return;
    void run(() => send(`${API}/${selected.id}`, "POST", { action: "publish" }), "Berita terbit. Akan tampil di melinda.co.id dalam beberapa menit.");
  }
  function withdraw() {
    if (!selected || !window.confirm("Berita ini akan hilang dari melinda.co.id dalam beberapa menit. Lanjutkan?")) return;
    void run(() => send(`${API}/${selected.id}`, "POST", { action: "withdraw" }), "Berita ditarik dari website.");
  }

  return (
    <div className="referral-inbox">
      <header className="referral-inbox-head">
        <div>
          <p className="referral-kicker">Website rumah sakit</p>
          <h1>Berita website</h1>
          <p>Berita yang diterbitkan di sini tampil di halaman Berita melinda.co.id.</p>
        </div>
        {!unavailable && (
          <div className="referral-inbox-head-actions">
            <button type="button" className="referral-button-secondary" onClick={() => open(null)}>Tulis berita baru</button>
          </div>
        )}
      </header>

      {unavailable ? (
        <p className="referral-error" role="status">{unavailable}</p>
      ) : (
        <div className="referral-inbox-grid">
          {rows.length === 0 ? (
            <p className="referral-inbox-empty">Belum ada berita. Tulis berita pertama di formulir ini.</p>
          ) : (
            <ol className="referral-inbox-list" aria-label="Daftar berita">
              {rows.map((row) => (
                <li key={row.id}>
                  <button type="button" className={row.id === selectedId ? "referral-inbox-row is-selected" : "referral-inbox-row"} onClick={() => open(row)}>
                    <span className="referral-inbox-row-top"><strong>{row.content.title}</strong><span className={STATUS_CLASSES[row.status]}>{STATUS_LABELS[row.status]}</span></span>
                    <span className="referral-inbox-row-meta">{CATEGORY_LABELS[row.content.category]}</span>
                  </button>
                </li>
              ))}
            </ol>
          )}

          <section className="referral-inbox-detail" aria-live="polite">
            <div className="referral-inbox-detail-head">
              <h2>{selected ? "Ubah berita" : "Berita baru"}</h2>
              {selected && <span className={STATUS_CLASSES[selected.status]}>{STATUS_LABELS[selected.status]}</span>}
            </div>
            <p className="referral-note">Jangan menulis nama pasien, NIK, nomor rekam medis atau tanggal lahir pasien.</p>
            {selected?.status === "terbit" && <p className="referral-inbox-row-meta">Berita ini sedang tampil di website. Perubahan yang disimpan ikut tampil dalam beberapa menit.</p>}

            <label className="referral-field">
              <span>Kategori</span>
              <select value={form.category} onChange={(event) => set({ category: event.target.value as PublicNewsCategory })}>
                {CATEGORIES.map((category) => <option key={category} value={category}>{CATEGORY_LABELS[category]}</option>)}
              </select>
            </label>
            <label className="referral-field">
              <span>Judul</span>
              <input type="text" value={form.title} maxLength={140} aria-describedby="public-news-title-help" onChange={(event) => set({ title: event.target.value })} />
            </label>
            <p id="public-news-title-help" className="referral-inbox-row-meta">8 sampai 140 karakter. Judul berita terbit tidak mengubah alamat halamannya.</p>
            <label className="referral-field">
              <span>Ringkasan</span>
              <textarea value={form.summary} maxLength={300} rows={3} aria-describedby="public-news-summary-help" onChange={(event) => set({ summary: event.target.value })} />
            </label>
            <p id="public-news-summary-help" className="referral-inbox-row-meta">40 sampai 300 karakter. Tampil di daftar berita.</p>
            <label className="referral-field">
              <span>Sorotan</span>
              <textarea value={form.highlights} rows={4} aria-describedby="public-news-highlights-help" onChange={(event) => set({ highlights: event.target.value })} />
            </label>
            <p id="public-news-highlights-help" className="referral-inbox-row-meta">Boleh kosong. Satu sorotan per baris, paling banyak lima.</p>
            <label className="referral-field">
              <span>Isi berita</span>
              <textarea value={form.body} rows={12} aria-describedby="public-news-body-help" onChange={(event) => set({ body: event.target.value })} />
            </label>
            <p id="public-news-body-help" className="referral-inbox-row-meta">Pisahkan paragraf dengan satu baris kosong. Paling banyak 20 paragraf.</p>

            <div className="referral-actions">
              <button type="button" className="director-button" disabled={busy} onClick={save}>{selected?.status === "terbit" ? "Simpan perubahan" : "Simpan draf"}</button>
              {selected && selected.status !== "terbit" && <button type="button" className="referral-button-secondary" disabled={busy || dirty} onClick={publish}>Terbitkan</button>}
              {selected?.status === "terbit" && <button type="button" className="referral-button-secondary" disabled={busy} onClick={withdraw}>Tarik dari website</button>}
            </div>
            {selected && selected.status !== "terbit" && dirty && <p className="referral-inbox-row-meta">Simpan dulu perubahan ini sebelum menerbitkan.</p>}
            {message && <p className="referral-inbox-message" role="status">{message}</p>}
            {error && <p className="referral-error" role="alert">{error}</p>}
          </section>
        </div>
      )}
    </div>
  );
}
