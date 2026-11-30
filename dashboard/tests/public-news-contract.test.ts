import { describe, expect, it } from "vitest";
import {
  parsePublicNewsContent,
  parsePublicNewsFeed,
  publicNewsText,
  PublicNewsValidationError,
  slugFromTitle,
} from "@/lib/public-news/public-news-contract";
import fixture from "./fixtures/public-news-feed.v1.json";

type LooseItem = {
  [key: string]: unknown;
  slug: string;
  category: string;
  title: string;
  summary: string;
  highlights: string[];
  paragraphs: string[];
  image: { url: string; alt: string } | null;
  publishedAt: string;
};
type LooseFeed = { schemaVersion: number; generatedAt: string; items: LooseItem[] };

const draft = (): LooseFeed => structuredClone(fixture) as LooseFeed;
const bad = (patch: (feed: LooseFeed) => void) => {
  const feed = draft();
  patch(feed);
  expect(() => parsePublicNewsFeed(feed)).toThrow(PublicNewsValidationError);
};

describe("public news contract v1", () => {
  it("accepts the shared fixture", () => {
    expect(parsePublicNewsFeed(fixture).items).toHaveLength(2);
  });

  it("rejects every violation of the closed contract", () => {
    bad((d) => { d.schemaVersion = 2; });
    bad((d) => { d.items[0].extra = true; });
    bad((d) => { d.items[0].slug = "Bad Slug"; });
    bad((d) => { d.items[0].category = "promo"; });
    bad((d) => { d.items[0].title = "Pendek"; });
    bad((d) => { d.items[0].summary = "x".repeat(301); });
    bad((d) => { d.items[0].highlights = Array<string>(6).fill("Sorotan contoh."); });
    bad((d) => { d.items[0].paragraphs = []; });
    bad((d) => { d.items[1].image = { url: "http://contoh.example/a.webp", alt: "Contoh" }; });
    bad((d) => { d.items[0].publishedAt = "kemarin"; });
    bad((d) => { d.items[0].publishedAt = "2026-13-45T99:00:00Z"; });
    bad((d) => { d.items[0].summary += "\u0007"; });
    bad((d) => { d.items = Array.from({ length: 51 }, (_, i) => ({ ...d.items[0], slug: `contoh-${i}` })); });
    bad((d) => { d.items[1].slug = d.items[0].slug; });
    expect(() => parsePublicNewsFeed(null)).toThrow(PublicNewsValidationError);
  });

  it("rejects text the website refuses: a line break or a tab inside a field", () => {
    bad((d) => { d.items[0].paragraphs = ["Baris contoh pertama.\nBaris contoh kedua."]; });
    bad((d) => { d.items[0].title = "Judul contoh\tdengan tab"; });
  });

  it("parses content without slug and date, and refuses extra keys", () => {
    const { slug, publishedAt, ...content } = fixture.items[0];
    expect(slug).toBe("dokter-contoh-bergabung");
    expect(publishedAt).toBe("2026-11-30T03:00:00Z");
    expect(parsePublicNewsContent(content)).toEqual(content);
    expect(() => parsePublicNewsContent({ ...content, slug: "x-y-z" })).toThrow(PublicNewsValidationError);
    expect(publicNewsText(parsePublicNewsContent(content))).toContain(content.paragraphs[1]);
  });

  it("derives a slug from a title", () => {
    expect(slugFromTitle("Dokter Contoh Bergabung di Poli Contoh!")).toBe("dokter-contoh-bergabung-di-poli-contoh");
    expect(slugFromTitle("  Vaksinasi  Anak —  Jadwal Baru  ")).toBe("vaksinasi-anak-jadwal-baru");
    expect(slugFromTitle("É".repeat(200)).length).toBeLessThanOrEqual(96);
    expect(slugFromTitle(`${"a".repeat(95)} b c`)).toBe("a".repeat(95));
  });
});
