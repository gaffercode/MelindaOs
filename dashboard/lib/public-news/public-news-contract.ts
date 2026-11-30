import schemaDocument from "../../schemas/public-news-v1.schema.json";
import { matchClosedSchema, PublisherValidationError } from "../publisher-contract";

/**
 * Contract public-news v1: news that staff publish for the hospital website.
 * It is a separate content type from the Director's internal `news_edition`.
 */
export const PUBLIC_NEWS_CATEGORIES = ["kesehatan", "sdm", "layanan", "fasilitas", "pengumuman"] as const;
export type PublicNewsCategory = (typeof PUBLIC_NEWS_CATEGORIES)[number];

export type PublicNewsContent = {
  category: PublicNewsCategory;
  title: string;
  summary: string;
  highlights: string[];
  paragraphs: string[];
  image: null | { url: string; alt: string };
};
export type PublicNewsItem = PublicNewsContent & { slug: string; publishedAt: string };
export type PublicNewsFeed = { schemaVersion: 1; generatedAt: string; items: PublicNewsItem[] };

export class PublicNewsValidationError extends Error {
  constructor(public readonly path: string) {
    super(`Format berita publik tidak valid: ${path}`);
    this.name = "PublicNewsValidationError";
  }
}

const CONTENT_SCHEMA = { $ref: "#/$defs/content", $defs: schemaDocument.$defs };

function check(value: unknown, schema: Parameters<typeof matchClosedSchema>[1], path: string): void {
  try {
    matchClosedSchema(value, schema, path);
  } catch (error) {
    if (error instanceof PublisherValidationError) throw new PublicNewsValidationError(error.path);
    throw error;
  }
}

/** Parse untrusted content for one item (no slug, no date). Unknown keys are refused. */
export function parsePublicNewsContent(value: unknown): PublicNewsContent {
  check(value, CONTENT_SCHEMA, "content");
  return value as PublicNewsContent;
}

/** Parse an untrusted feed. Also refuses an impossible date and a repeated slug. */
export function parsePublicNewsFeed(value: unknown): PublicNewsFeed {
  check(value, schemaDocument, "feed");
  const feed = value as PublicNewsFeed;
  if (!Number.isFinite(Date.parse(feed.generatedAt))) throw new PublicNewsValidationError("feed.generatedAt");
  const seen = new Set<string>();
  feed.items.forEach((item, index) => {
    if (!Number.isFinite(Date.parse(item.publishedAt))) throw new PublicNewsValidationError(`feed.items[${index}].publishedAt`);
    if (seen.has(item.slug)) throw new PublicNewsValidationError(`feed.items[${index}].slug`);
    seen.add(item.slug);
  });
  return feed;
}

/** Lowercase ASCII words joined by single hyphens, at most 96 characters. */
export function slugFromTitle(title: string): string {
  return title
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 96)
    .replace(/-+$/, "");
}

/** All reader-visible text of an item, for the patient-identifier scan. */
export function publicNewsText(content: PublicNewsContent): string {
  return [content.title, content.summary, ...content.highlights, ...content.paragraphs].join("\n");
}
