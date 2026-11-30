import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as route from "@/app/api/public/news/route";
import { parsePublicNewsFeed, type PublicNewsItem } from "@/lib/public-news/public-news-contract";
import fixture from "./fixtures/public-news-feed.v1.json";
import { stubAccessEnv } from "./helpers/access-test-env";

const URL_FEED = "https://synthetic.example/api/public/news";
const items = fixture.items as PublicNewsItem[];
/** The store returns the instant with an offset; the feed always writes it as UTC with milliseconds. */
const published = items.map((item) => ({ ...item, publishedAt: new Date(item.publishedAt).toISOString() }));

type Row = Record<string, unknown>;
function rowOf({ slug, publishedAt, ...payload }: PublicNewsItem, overrides: Row = {}): Row {
  return {
    id: "00000000-0000-4000-8000-0000000000b1", slug, status: "terbit", payload,
    createdBy: "staf-contoh", createdAt: publishedAt, updatedBy: "staf-contoh", updatedAt: publishedAt,
    publishedBy: "staf-contoh", publishedAt, withdrawnBy: null, withdrawnAt: null, ...overrides,
  };
}

let commands: { command: string; args: Record<string, unknown> }[];
let rows: Row[];
let rateAllowed: boolean;
let storeStatus: number;
let fetchCalls: number;

beforeEach(() => {
  commands = []; rows = items.map((item) => rowOf(item)); rateAllowed = true; storeStatus = 200; fetchCalls = 0;
  stubAccessEnv();
  vi.spyOn(console, "error").mockImplementation(() => undefined);
  vi.stubGlobal("fetch", async (_input: string, init: RequestInit = {}) => {
    fetchCalls += 1;
    const { command = "", args = {} } = JSON.parse(String(init.body)) as { command?: string; args?: Record<string, unknown> };
    commands.push({ command, args });
    if (storeStatus !== 200) return new Response("unavailable", { status: storeStatus });
    if (command === "rate_limit") return Response.json({ allowed: rateAllowed });
    return Response.json({ items: rows });
  });
});
afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

const get = (headers: Record<string, string> = {}) => route.GET(new Request(URL_FEED, { headers: { "X-Forwarded-For": "203.0.113.9", ...headers } }));

describe("GET /api/public/news", () => {
  it("answers the published items as a valid feed to a caller with no session", async () => {
    const response = await get();
    expect(response.status).toBe(200);
    const body = (await response.json()) as { generatedAt: string; items: unknown[] };
    expect(parsePublicNewsFeed(structuredClone(body)).items).toHaveLength(2);
    expect(body).toEqual({ schemaVersion: 1, generatedAt: body.generatedAt, items: published });
    expect(Math.abs(Date.parse(body.generatedAt) - Date.now())).toBeLessThan(60_000);
  });

  it("reads only the published list and counts the call against the caller's address", async () => {
    await get();
    expect(commands.map((entry) => entry.command)).toEqual(["rate_limit", "list_published"]);
    expect(commands[0].args).toEqual({ bucket: "public-news-ip:203.0.113.9", limit: 60, seconds: 60 });
    expect(commands[1].args).toEqual({ limit: 50 });
  });

  it("counts every address of one IPv6 /64 against a single bucket", async () => {
    await get({ "X-Forwarded-For": "2001:db8:1:2:aaaa::1" });
    await get({ "X-Forwarded-For": "2001:db8:1:2:bbbb::2" });
    expect(commands.filter((entry) => entry.command === "rate_limit").map((entry) => entry.args.bucket))
      .toEqual(["public-news-ip:2001:db8:1:2::/64", "public-news-ip:2001:db8:1:2::/64"]);
  });

  it.each(["draf", "ditarik"])("never shows a row whose status is %s, even if the store returns it", async (status) => {
    rows = [rowOf(items[0], { status }), rowOf(items[1])];
    const body = (await (await get()).json()) as { items: { slug: string }[] };
    expect(body.items.map((item) => item.slug)).toEqual([items[1].slug]);
  });

  it("drops a corrupt row and still answers a valid feed", async () => {
    rows = [rowOf(items[0], { payload: { title: "rusak" } }), rowOf(items[1])];
    const response = await get();
    expect(response.status).toBe(200);
    expect(parsePublicNewsFeed(await response.json()).items.map((item) => item.slug)).toEqual([items[1].slug]);
  });

  it("answers 429 when the address has used its allowance", async () => {
    rateAllowed = false;
    const response = await get();
    expect(response.status).toBe(429);
    expect(commands.map((entry) => entry.command)).toEqual(["rate_limit"]);
  });

  it("answers 503 with no feed body when the store is unreachable", async () => {
    storeStatus = 500;
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("items");
  });

  it("answers 503 with no feed body when the built feed breaks the contract", async () => {
    rows = [rowOf(items[0]), rowOf(items[0])]; // the same slug twice
    const response = await get();
    expect(response.status).toBe(503);
    expect(await response.json()).not.toHaveProperty("items");
  });

  it("answers an empty feed in file mode without calling the store", async () => {
    vi.stubEnv("MELINDAOS_DIRECTOR_STORE", undefined);
    vi.stubEnv("VERCEL", undefined);
    const response = await get();
    expect(response.status).toBe(200);
    expect(parsePublicNewsFeed(await response.json()).items).toEqual([]);
    expect(fetchCalls).toBe(0);
  });

  it("is never cached or indexed and sets no cross-origin header", async () => {
    const response = await get({ Origin: "https://melinda.co.id" });
    expect(response.headers.get("Cache-Control")).toBe("no-store");
    expect(response.headers.get("X-Robots-Tag")).toContain("noindex");
    expect(response.headers.get("Access-Control-Allow-Origin")).toBeNull();
  });

  it("exports GET only", () => {
    expect(["GET", "HEAD", "OPTIONS", "POST", "PUT", "PATCH", "DELETE"].filter((method) => method in route)).toEqual(["GET"]);
  });
});
