import type { DirectorAuthConfiguration } from "@/lib/director/director-auth";
import { DirectorStoreError } from "@/lib/director/director-store";
import { parsePublicNewsContent, type PublicNewsContent, type PublicNewsItem } from "./public-news-contract";

const RPC = "melinda_public_news" as const;

export type PublicNewsStatus = "draf" | "terbit" | "ditarik";
export type StoredPublicNews = {
  id: string;
  slug: string;
  status: PublicNewsStatus;
  content: PublicNewsContent;
  createdBy: string;
  createdAt: string;
  updatedBy: string;
  updatedAt: string;
  publishedBy: string | null;
  publishedAt: string | null;
  withdrawnBy: string | null;
  withdrawnAt: string | null;
};

export class PublicNewsSlugTakenError extends Error {
  constructor() {
    super("Judul ini sudah dipakai berita lain.");
    this.name = "PublicNewsSlugTakenError";
  }
}

type StoreRow = Omit<StoredPublicNews, "content"> & { payload: unknown };

/** A stored row with validated content; a corrupt row is dropped instead of rendered. */
function toStored(row: StoreRow | null): StoredPublicNews | null {
  if (!row) return null;
  try {
    const { payload, ...rest } = row;
    return { ...rest, content: parsePublicNewsContent(payload) };
  } catch {
    return null;
  }
}

async function write(config: DirectorAuthConfiguration, command: string, args: Record<string, unknown>): Promise<StoredPublicNews> {
  const { news } = await config.store.call<{ news: StoreRow }>(command, args, RPC);
  const stored = toStored(news);
  if (!stored) throw new Error("public_news_invalid");
  return stored;
}

export async function createPublicNews(
  config: DirectorAuthConfiguration,
  input: { slug: string; content: PublicNewsContent; actor: string; confirmedNames: string[] },
): Promise<StoredPublicNews> {
  try {
    return await write(config, "create", { slug: input.slug, payload: input.content, actor: input.actor, confirmedNames: input.confirmedNames });
  } catch (error) {
    if (error instanceof DirectorStoreError && error.code === "slug_taken") throw new PublicNewsSlugTakenError();
    throw error;
  }
}

export async function updatePublicNews(
  config: DirectorAuthConfiguration,
  input: { id: string; content: PublicNewsContent; actor: string; confirmedNames: string[] },
): Promise<StoredPublicNews> {
  return write(config, "update", { id: input.id, payload: input.content, actor: input.actor, confirmedNames: input.confirmedNames });
}

export async function publishPublicNews(
  config: DirectorAuthConfiguration,
  input: { id: string; actor: string; confirmedNames: string[] },
): Promise<StoredPublicNews> {
  return write(config, "publish", { id: input.id, actor: input.actor, confirmedNames: input.confirmedNames });
}

export async function withdrawPublicNews(config: DirectorAuthConfiguration, input: { id: string; actor: string }): Promise<StoredPublicNews> {
  return write(config, "withdraw", { id: input.id, actor: input.actor });
}

export async function getPublicNews(config: DirectorAuthConfiguration, id: string): Promise<StoredPublicNews | null> {
  const { news } = await config.store.call<{ news: StoreRow | null }>("get", { id }, RPC);
  return toStored(news);
}

/** Every status, newest change first. For signed-in staff only. */
export async function listPublicNews(config: DirectorAuthConfiguration): Promise<StoredPublicNews[]> {
  const { items } = await config.store.call<{ items: StoreRow[] }>("list", { limit: 200 }, RPC);
  return items.map(toStored).filter((row): row is StoredPublicNews => row !== null);
}

/**
 * Published items in the feed's shape, newest first. The database already filters by status;
 * a row that is not `terbit`, has no usable date or has corrupt content is dropped here as well.
 */
export async function listPublishedPublicNews(config: DirectorAuthConfiguration): Promise<PublicNewsItem[]> {
  const { items } = await config.store.call<{ items: StoreRow[] }>("list_published", { limit: 50 }, RPC);
  return items.flatMap((row) => {
    const stored = toStored(row);
    const published = stored?.publishedAt ? Date.parse(stored.publishedAt) : Number.NaN;
    if (!stored || stored.status !== "terbit" || !Number.isFinite(published)) return [];
    return [{ slug: stored.slug, ...stored.content, publishedAt: new Date(published).toISOString() }];
  });
}
