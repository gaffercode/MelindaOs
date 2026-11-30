import { describe, expect, it } from "vitest";
import type { DirectorAuthConfiguration } from "@/lib/director/director-auth";
import { DirectorStoreError } from "@/lib/director/director-store";
import { parsePublicNewsContent } from "@/lib/public-news/public-news-contract";
import {
  createPublicNews,
  getPublicNews,
  listPublicNews,
  listPublishedPublicNews,
  publishPublicNews,
  PublicNewsSlugTakenError,
  updatePublicNews,
  withdrawPublicNews,
} from "@/lib/public-news/public-news-store";
import fixture from "./fixtures/public-news-feed.v1.json";

const { slug, publishedAt: _publishedAt, ...rawContent } = fixture.items[0];
const content = parsePublicNewsContent(rawContent);
const id = "00000000-0000-4000-8000-000000000001";
const row = {
  id, slug, status: "draf", payload: content,
  createdBy: "staf-contoh", createdAt: "2026-11-30T02:00:00+00:00",
  updatedBy: "staf-contoh", updatedAt: "2026-11-30T02:00:00+00:00",
  publishedBy: null, publishedAt: null, withdrawnBy: null, withdrawnAt: null,
};
const published = { ...row, status: "terbit", publishedBy: "staf-contoh", publishedAt: "2026-11-30T03:00:00.123456+00:00" };

function configWith(responses: Record<string, unknown>) {
  const calls: { command: string; args: Record<string, unknown>; rpc: string }[] = [];
  const config = {
    store: {
      call: async (command: string, args: Record<string, unknown>, rpc: string) => {
        calls.push({ command, args, rpc });
        if (!(command in responses)) throw new Error(`unexpected command ${command}`);
        const response = responses[command];
        if (response instanceof Error) throw response;
        return response;
      },
    },
  } as unknown as DirectorAuthConfiguration;
  return { config, calls };
}

describe("public news store", () => {
  it("creates through the public news RPC and returns the parsed row", async () => {
    const { config, calls } = configWith({ create: { news: row } });
    const stored = await createPublicNews(config, { slug, content, actor: "staf-contoh", confirmedNames: ["Ibu Contoh"] });
    expect(calls).toEqual([{ command: "create", args: { slug, payload: content, actor: "staf-contoh", confirmedNames: ["Ibu Contoh"] }, rpc: "melinda_public_news" }]);
    expect(stored).toMatchObject({ id, slug, status: "draf", content, createdBy: "staf-contoh", publishedAt: null });
    expect(_publishedAt).toBe("2026-11-30T03:00:00Z");
  });

  it("turns a taken slug into PublicNewsSlugTakenError and passes other store errors through", async () => {
    const taken = configWith({ create: new DirectorStoreError(503, "slug_taken") });
    await expect(createPublicNews(taken.config, { slug, content, actor: "staf-contoh", confirmedNames: [] })).rejects.toBeInstanceOf(PublicNewsSlugTakenError);
    const down = configWith({ create: new DirectorStoreError(503, "unreachable") });
    await expect(createPublicNews(down.config, { slug, content, actor: "staf-contoh", confirmedNames: [] })).rejects.toBeInstanceOf(DirectorStoreError);
  });

  it("sends update, publish and withdraw with the id and the actor", async () => {
    const { config, calls } = configWith({ update: { news: row }, publish: { news: published }, withdraw: { news: { ...published, status: "ditarik" } } });
    await updatePublicNews(config, { id, content, actor: "staf-contoh", confirmedNames: [] });
    expect((await publishPublicNews(config, { id, actor: "staf-contoh", confirmedNames: ["Sdr. Contoh"] })).status).toBe("terbit");
    expect((await withdrawPublicNews(config, { id, actor: "staf-contoh" })).status).toBe("ditarik");
    expect(calls.map((call) => [call.command, call.args])).toEqual([
      ["update", { id, payload: content, actor: "staf-contoh", confirmedNames: [] }],
      ["publish", { id, actor: "staf-contoh", confirmedNames: ["Sdr. Contoh"] }],
      ["withdraw", { id, actor: "staf-contoh" }],
    ]);
  });

  it("refuses a written row that comes back corrupt", async () => {
    const { config } = configWith({ publish: { news: { ...published, payload: { title: "rusak" } } } });
    await expect(publishPublicNews(config, { id, actor: "staf-contoh", confirmedNames: [] })).rejects.toThrow("public_news_invalid");
  });

  it("gets one row, and answers null for an unknown id or a corrupt row", async () => {
    const found = configWith({ get: { news: row } });
    expect((await getPublicNews(found.config, id))?.slug).toBe(slug);
    expect(found.calls).toEqual([{ command: "get", args: { id }, rpc: "melinda_public_news" }]);
    expect(await getPublicNews(configWith({ get: { news: null } }).config, id)).toBeNull();
    expect(await getPublicNews(configWith({ get: { news: { ...row, payload: { title: "rusak" } } } }).config, id)).toBeNull();
  });

  it("lists every status for staff and drops a corrupt row without throwing", async () => {
    const { config, calls } = configWith({ list: { items: [row, { ...row, id: "00000000-0000-4000-8000-000000000002", payload: [] }] } });
    const rows = await listPublicNews(config);
    expect(rows.map((entry) => entry.id)).toEqual([id]);
    expect(calls).toEqual([{ command: "list", args: { limit: 200 }, rpc: "melinda_public_news" }]);
  });

  it("lists published items for the feed with list_published only, in the contract's shape", async () => {
    const corrupt = { ...published, id: "00000000-0000-4000-8000-000000000002", slug: "rusak-contoh", payload: { title: "rusak" } };
    const withdrawn = { ...published, id: "00000000-0000-4000-8000-000000000003", slug: "ditarik-contoh", status: "ditarik" };
    const undated = { ...published, id: "00000000-0000-4000-8000-000000000004", slug: "tanpa-tanggal-contoh", publishedAt: null };
    const { config, calls } = configWith({ list_published: { items: [published, corrupt, withdrawn, undated] } });
    const items = await listPublishedPublicNews(config);
    expect(items).toEqual([{ slug, ...content, publishedAt: "2026-11-30T03:00:00.123Z" }]);
    expect(calls).toEqual([{ command: "list_published", args: { limit: 50 }, rpc: "melinda_public_news" }]);
  });
});
