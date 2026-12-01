import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "@/app/api/mcp/route";
import type { KnowledgeChunk, KnowledgeDocument } from "@/lib/contracts";
import { hashSecret } from "@/lib/director/director-auth";
import {
  agentMayUse,
  agentProfile,
  CLINICAL_TOOLS,
  collectAgentTokenHashes,
  knowledgePathAllowed,
  MCP_CANONICAL_TOOLS,
  OPS_BOT_IDS,
  OPS_BOT_TOKEN_ENV,
  type McpToolName,
  type OpsBotId,
} from "@/lib/mcp/agents";
import type { McpAuthContext } from "@/lib/mcp/auth";
import { CONSEQUENTIAL_TOOLS } from "@/lib/mcp/gate";

const readMedifySnapshot = vi.fn();
vi.mock("@/lib/medify/medify-snapshot-store", () => ({ readMedifySnapshot: (...args: unknown[]) => readMedifySnapshot(...args) }));

const doc = (path: string, docId: string, title: string, authorityLevel?: string): KnowledgeDocument => ({
  path, category: "A", title, docId, domain: "Sintetis", department: "", lastReviewed: "", tags: [],
  searchableText: title.toLowerCase(), ...(authorityLevel ? { authorityLevel } : {}),
});
const MUTU = doc("knowledge/11_MACHINE_READABLE/starkes/bab-mutu.md", "STARKES-1", "Standar mutu");
const HRD = doc("knowledge/11_MACHINE_READABLE/starkes/hrd/sip.md", "SIP-1", "Register SIP");
const REGULASI = doc("knowledge/07_LEGAL_REGULATORY/izin-operasional.md", "IZIN-1", "Izin operasional");
const PEDOMAN = doc("knowledge/06_CLINICAL/pedoman/pnpk-sintetis.md", "PNPK-1", "PNPK sintetis");
const LAIN = doc("knowledge/01_HOSPITAL/sintetis/operasional.md", "OPS-1", "Operasional umum");
const L5 = doc("knowledge/06_CLINICAL/pedoman/rahasia.md", "L5-1", "Pedoman rahasia", "L5_CLINICAL_ONLY");
const DOCS = [MUTU, HRD, REGULASI, PEDOMAN, LAIN, L5];
const chunk = (d: KnowledgeDocument): KnowledgeChunk => ({ id: `${d.docId}#isi`, docId: d.docId, path: d.path, title: d.title, headingPath: ["Isi"], text: `Isi ${d.title}` });

vi.mock("@/lib/repository", async (original) => ({
  ...(await original<typeof import("@/lib/repository")>()),
  loadKnowledgeDocuments: async () => DOCS,
  loadKnowledgeChunks: async () => DOCS.map(chunk),
}));
vi.mock("@/lib/ask/http", () => ({ sharedRetriever: async () => ({ search: () => DOCS.map((d) => ({ chunk: chunk(d), score: 1 })) }) }));

const { executeMcpTool } = await import("@/lib/mcp/tools");

const EXPECTED: Record<OpsBotId, { tools: readonly McpToolName[]; medify: readonly string[] }> = {
  "mel-exec-ops": {
    tools: ["agent_overview", "baca_morning_brief", "baca_warta", "baca_task_vault", "baca_tugas", "baca_jadwal_struktural", "baca_medify"],
    medify: ["bed", "outpatient", "igd_visits", "igd_diagnoses", "inpatient", "inpatient_indicators", "diagnostics", "finance", "pharmacy", "staff", "satusehat", "patients", "payer"],
  },
  "mel-finance-ops": { tools: ["agent_overview", "baca_task_vault", "baca_morning_brief", "baca_medify"], medify: ["finance", "pharmacy", "payer"] },
  "mel-hospital-ops": {
    tools: ["agent_overview", "baca_task_vault", "baca_tugas", "baca_jadwal_struktural", "baca_morning_brief", "baca_medify"],
    medify: ["bed", "outpatient", "igd_visits", "igd_diagnoses", "inpatient", "diagnostics"],
  },
  "mel-quality-ops": {
    tools: ["agent_overview", "baca_task_vault", "baca_tugas", "baca_morning_brief", "baca_medify", "daftar_dokumen", "cari_dokumen", "baca_dokumen"],
    medify: ["inpatient_indicators"],
  },
  "mel-medical-ops": { tools: ["agent_overview", "daftar_dokumen", "cari_dokumen", "baca_dokumen"], medify: [] },
  "mel-legal-ops": { tools: ["agent_overview", "baca_task_vault", "daftar_dokumen", "cari_dokumen", "baca_dokumen"], medify: [] },
  "mel-people-ops": { tools: ["agent_overview", "baca_task_vault", "baca_jadwal_struktural", "baca_medify"], medify: ["staff"] },
  "mel-claims-ops": { tools: ["agent_overview", "baca_task_vault", "baca_medify"], medify: ["payer", "satusehat"] },
  "mel-service-ops": { tools: ["agent_overview", "baca_task_vault", "baca_warta", "baca_medify"], medify: ["outpatient", "igd_visits", "patients"] },
  "mel-media-ops": { tools: ["agent_overview", "baca_warta"], medify: [] },
};

const NOW = new Date("2026-12-01T02:00:00.000Z");
const FRESH = "2026-12-01T00:00:00.000Z";

function snapshot(diagnosis = "Demam") {
  return {
    date: "2026-12-01",
    bed: { observedAt: FRESH, wards: [{ ward: "Anggrek", kelas: "1", occupied: 4, capacity: 10 }] },
    outpatient: {
      observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01", visitsToday: 40,
      daily: [{ date: "2026-12-01", visits: 40 }], byClinic: [{ name: "Kandungan", visits: 12 }],
      newPatients: 5, returningPatients: 35, byPayer: [{ name: "BPJS", visits: 30 }],
    },
    igd: { observedAt: FRESH, visitsToday: 8, daily: [{ date: "2026-12-01", visits: 8 }], topDiagnoses: [{ name: diagnosis, visits: 2 }] },
    inpatient: {
      observedAt: FRESH,
      daily: [{ date: "2026-12-01", admissions: 6, bor: 55 }],
      monthly: [{ month: "2026-12", admissions: 80, bor: 60, toi: 1.2, bto: 4, ndr: 2, gdr: 3 }],
    },
    finance: { observedAt: FRESH, cashToday: 1000, revenueToday: 2000, receivablesTotal: 3000, payablesTotal: 400 },
    inpatientMix: {
      observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01",
      topDiagnoses: [{ name: "O80", count: 3 }], byWard: [{ name: "Anggrek", count: 4 }], byDpjp: [{ name: "dr. Contoh", count: 4 }],
      byPayer: [{ name: "BPJS", count: 5 }], byStatus: [{ name: "pulang", percent: 80 }], byGender: [{ name: "P", percent: 90 }],
    },
    igdMix: { observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01", byDischarge: [], byPayer: [{ name: "Umum", count: 2 }] },
    diagnostics: {
      observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01",
      labPk: { topTests: [], responseTime: [] }, labPa: { topTests: [], responseTime: [] },
      radiology: { topTests: [{ name: "USG", count: 7 }], responseTime: [] },
    },
    pharmacy: { observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01", stockByUnit: [{ name: "Gudang", rupiah: 10 }], topByValue: [], topByQuantity: [], byCategory: [] },
    staff: { observedAt: FRESH, byType: [{ name: "Bidan", count: 20 }], byStatus: [{ name: "aktif", count: 40 }], activeMonthly: [], leftMonthly: [] },
    satusehat: { observedAt: FRESH, periodStart: "2026-12-01", periodEnd: "2026-12-01", globalPercent: 90, expected: 10, sent: 9, failed: 1, notSent: 0, lastUpdate: "pagi", resources: [] },
    patients: { observedAt: FRESH, total: 1000, newToday: 3, transactionsToday: 50, byPayer: [{ name: "BPJS", count: 700 }], monthlyVisits: [], newMonthly: [] },
  };
}

function pull(diagnosis = "Demam", receivedAt = FRESH) {
  readMedifySnapshot.mockResolvedValue({ status: "current", snapshot: snapshot(diagnosis), receivedAt, checkedAt: FRESH, message: null });
}

const ctx = (agentId: OpsBotId, config: McpAuthContext["config"] = null): McpAuthContext => ({ agentId, mode: "agent_token", credential: agentId, config });

function rpc(method: string, params: unknown, token?: string) {
  return new Request("https://synthetic.example/api/mcp", {
    method: "POST",
    headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method, params }),
  });
}

const TOKENS = Object.fromEntries(OPS_BOT_IDS.map((id) => [id, `synthetic-ops-token-${id}`])) as Record<OpsBotId, string>;

describe("Ops bot profiles", () => {
  it("gives each bot only its own read tools, and no write or clinical tool to any of them", () => {
    expect(OPS_BOT_IDS).toHaveLength(10);
    for (const id of OPS_BOT_IDS) {
      const profile = agentProfile(id);
      expect(profile, id).not.toBeNull();
      expect([...(profile?.tools ?? [])].sort()).toEqual([...EXPECTED[id].tools].sort());
      expect(profile?.medifySections ? [...profile.medifySections] : []).toEqual([...EXPECTED[id].medify]);
      for (const tool of CLINICAL_TOOLS) expect(agentMayUse(id, tool), `${id} ${tool}`).toBe(false);
      for (const tool of CONSEQUENTIAL_TOOLS) expect(agentMayUse(id, tool), `${id} ${tool}`).toBe(false);
      expect(agentMayUse(id, "baca_jadwal"), id).toBe(false);
    }
    expect(agentMayUse("grok-ops", "sinkronkan_halaman")).toBe(true);
    expect(agentProfile("mel-finance-ops")?.id).not.toBe("director-legacy");
  });

  it("refuses a direct call to every tool outside that bot's profile", async () => {
    const args = { date: "2026-12-01", query: "mutu", path: "knowledge/x.md", task_id: "T1", status: "selesai", itemTitle: "Tugas", action: "approve", items: [{ start: "09:00", title: "Rapat" }] };
    for (const id of OPS_BOT_IDS) {
      for (const tool of MCP_CANONICAL_TOOLS) {
        if (agentProfile(id)?.tools.has(tool)) continue;
        await expect(executeMcpTool(tool, args, ctx(id), NOW), `${id} ${tool}`).rejects.toThrow(/Akses ditolak/);
      }
    }
  });
});

describe("baca_medify sections", () => {
  beforeEach(() => { readMedifySnapshot.mockReset(); pull(); });

  async function read(id: OpsBotId, diagnosis = "Demam", receivedAt = FRESH) {
    pull(diagnosis, receivedAt);
    return executeMcpTool("baca_medify", { date: "2026-12-01" }, ctx(id), NOW) as Promise<Record<string, unknown>>;
  }

  it("returns finance, pharmacy and payer to Finance Ops and nothing else", async () => {
    const view = await read("mel-finance-ops");
    expect(view.bagian).toEqual(["finance", "pharmacy", "payer"]);
    expect(view.keuangan).toMatchObject({ cashToday: 1000 });
    expect(view.farmasi).toMatchObject({ stockByUnit: [{ name: "Gudang", rupiah: 10 }] });
    expect(JSON.stringify(view.payer)).toContain("BPJS");
    const text = JSON.stringify(view);
    expect(text).not.toContain("Anggrek");
    expect(text).not.toContain("Bidan");
    expect(text).not.toContain("Demam");
    expect(text).not.toContain("USG");
    expect(view.segar).toBe(true);
  });

  it("returns staff aggregates only to People Ops", async () => {
    const view = await read("mel-people-ops");
    expect(view.kepegawaian).toMatchObject({ byType: [{ name: "Bidan", count: 20 }] });
    const text = JSON.stringify(view);
    expect(text).not.toContain("Anggrek");
    expect(text).not.toContain("1000");
    expect(text).not.toContain("BPJS");
  });

  it("returns bed, visits and diagnostics to Hospital Ops, without payer mix or named DPJP", async () => {
    const view = await read("mel-hospital-ops");
    expect(JSON.stringify(view.tempat_tidur)).toContain("Anggrek");
    expect(view.rawat_jalan).toMatchObject({ kunjungan_hari_ini: 40 });
    expect(JSON.stringify(view.rawat_jalan)).not.toContain("BPJS");
    expect(view.diagnosis_igd).toEqual([{ name: "Demam", visits: 2 }]);
    expect(JSON.stringify(view.penunjang)).toContain("USG");
    expect(JSON.stringify(view)).not.toContain("dr. Contoh");
    expect(view.keuangan).toBeUndefined();
    expect(view.kepegawaian).toBeUndefined();
  });

  it("returns only monthly BOR/NDR/GDR style indicators to Quality Ops", async () => {
    const view = await read("mel-quality-ops");
    expect(view.indikator_rawat_inap).toEqual([{ bulan: "2026-12", bor: 60, toi: 1.2, bto: 4, ndr: 2, gdr: 3 }]);
    expect(JSON.stringify(view)).not.toContain("admissions");
    expect(JSON.stringify(view)).not.toContain("Anggrek");
  });

  it("returns payer and SATUSEHAT to Claims Ops, and visit counts without diagnoses to Service Ops", async () => {
    const claims = await read("mel-claims-ops");
    expect(claims.satusehat).toMatchObject({ globalPercent: 90 });
    expect(JSON.stringify(claims.payer)).toContain("BPJS");
    expect(JSON.stringify(claims)).not.toContain("1000");
    expect(JSON.stringify(claims)).not.toContain("Bidan");
    const service = await read("mel-service-ops");
    expect(service.rawat_jalan).toMatchObject({ kunjungan_hari_ini: 40 });
    expect(service.igd).toMatchObject({ kunjungan_hari_ini: 8 });
    expect(service.pasien).toMatchObject({ terdaftar: 1000 });
    const text = JSON.stringify(service);
    expect(text).not.toContain("Demam");
    expect(text).not.toContain("BPJS");
    expect(service.diagnosis_igd).toBeUndefined();
  });

  it("lets Executive Ops see both finance and staff aggregates", async () => {
    const view = await read("mel-exec-ops");
    expect(view.keuangan).toMatchObject({ revenueToday: 2000 });
    expect(view.kepegawaian).toMatchObject({ byType: [{ name: "Bidan", count: 20 }] });
    expect(view.tempat_tidur).toBeTruthy();
  });

  it("marks a pull older than 24 hours as not fresh and still returns the allowed section", async () => {
    const view = await read("mel-finance-ops", "Demam", "2026-11-28T00:00:00.000Z");
    expect(view.segar).toBe(false);
    expect(view.catatan).toMatch(/tidak segar/);
    expect(view.keuangan).toMatchObject({ cashToday: 1000 });
  });

  it("refuses the call when an allowed section contains a patient identifier, and hides that text from a bot who cannot see the section", async () => {
    await expect(read("mel-hospital-ops", "Ny. Siti Aminah")).rejects.toThrow(/data pasien/);
    const finance = await read("mel-finance-ops", "Ny. Siti Aminah");
    expect(JSON.stringify(finance)).not.toContain("Siti");
    expect(finance.keuangan).toMatchObject({ cashToday: 1000 });
  });
});

describe("Ops knowledge folders", () => {
  const paths = (value: unknown) => JSON.stringify(value).match(/knowledge\/[^"]+\.md/g) ?? [];

  it("shows Quality, Medical and Legal Ops only their folders, and hides HR and L5 inside an allowed folder", async () => {
    expect(paths(await executeMcpTool("daftar_dokumen", {}, ctx("mel-quality-ops"), NOW))).toEqual([MUTU.path]);
    expect(paths(await executeMcpTool("cari_dokumen", { query: "sintetis" }, ctx("mel-quality-ops"), NOW))).toEqual([MUTU.path]);
    await expect(executeMcpTool("baca_dokumen", { path: HRD.path }, ctx("mel-quality-ops"), NOW)).rejects.toThrow(/tidak ditemukan/);
    await expect(executeMcpTool("baca_dokumen", { path: PEDOMAN.docId }, ctx("mel-quality-ops"), NOW)).rejects.toThrow(/tidak ditemukan/);
    expect(paths(await executeMcpTool("daftar_dokumen", {}, ctx("mel-medical-ops"), NOW))).toEqual([PEDOMAN.path]);
    await expect(executeMcpTool("baca_dokumen", { path: L5.docId }, ctx("mel-medical-ops"), NOW)).rejects.toThrow(/tidak ditemukan/);
    expect(paths(await executeMcpTool("daftar_dokumen", {}, ctx("mel-legal-ops"), NOW))).toEqual([REGULASI.path]);
    expect(knowledgePathAllowed(HRD.path, ["starkes"])).toBe(false);
    expect(knowledgePathAllowed(LAIN.path, ["pedoman"])).toBe(false);
  });
});

describe("Ops bot tokens", () => {
  beforeEach(() => {
    vi.unstubAllEnvs();
    vi.stubEnv("MELINDAOS_DIRECTOR_STORE", "supabase");
    vi.stubEnv("MELINDAOS_MCP_TOKEN", "");
    vi.stubEnv("MELINDAOS_MCP_TOKEN_HASH", "");
    vi.stubEnv("MELINDAOS_MCP_TOKEN_HASHES", "");
    vi.stubEnv("MELINDAOS_MCP_AGENT_TOKENS", "");
    for (const id of OPS_BOT_IDS) vi.stubEnv(OPS_BOT_TOKEN_ENV[id], hashSecret(TOKENS[id]));
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(console, "info").mockImplementation(() => undefined);
  });
  afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });

  it("answers 401 when the token is missing or unknown", async () => {
    expect((await POST(rpc("tools/list", {}))).status).toBe(401);
    expect((await POST(rpc("tools/list", {}, "synthetic-unknown-ops-token"))).status).toBe(401);
    expect((await GET(new Request("https://synthetic.example/api/mcp"))).status).toBe(401);
  });

  it("authenticates each bot as itself and lists only its tools", async () => {
    for (const id of OPS_BOT_IDS) {
      const discovery = await (await GET(new Request("https://synthetic.example/api/mcp", { headers: { Authorization: `Bearer ${TOKENS[id]}` } }))).json();
      expect(discovery, id).toMatchObject({ agentId: id, authMode: "agent_token", credential: id });
      expect(discovery.agentId).not.toBe("director-legacy");
      const body = await (await POST(rpc("tools/list", {}, TOKENS[id]))).json();
      const names = body.result.tools.map((tool: { name: string }) => tool.name).sort();
      expect(names, id).toEqual([...EXPECTED[id].tools].sort());
    }
  });

  it("denies write and clinical tools to a bot token on the wire", async () => {
    for (const name of ["ubah_status_tugas", "terbitkan_warta", "baca_handover", "baca_insiden", "baca_medify"]) {
      const body = await (await POST(rpc("tools/call", { name, arguments: { date: "2026-12-01" } }, TOKENS["mel-media-ops"]))).json();
      expect(body.result.isError, name).toBe(true);
      expect(body.result.content[0].text).toMatch(/Akses ditolak/);
    }
  });

  it("refuses to run an Ops bot id as director-legacy", async () => {
    vi.stubEnv("MELINDAOS_MCP_MEL_FINANCE_OPS_TOKEN_HASH", "");
    vi.stubEnv("MELINDAOS_MCP_TOKEN_HASHES", `mel-finance-ops=${hashSecret(TOKENS["mel-finance-ops"])}`);
    expect((await POST(rpc("tools/list", {}, TOKENS["mel-finance-ops"]))).status).toBe(503);
  });

  it("fails closed when the same bot is set in the JSON map and in its own variable", () => {
    expect(() => collectAgentTokenHashes({
      MELINDAOS_MCP_AGENT_TOKENS: JSON.stringify({ "mel-media-ops": "a".repeat(64) }),
      MELINDAOS_MCP_MEL_MEDIA_OPS_TOKEN_HASH: "b".repeat(64),
    })).toThrow(/Pilih satu/);
  });

  it("accepts two hashes in the bot variable during rotation", () => {
    const hashes = collectAgentTokenHashes({ MELINDAOS_MCP_MEL_LEGAL_OPS_TOKEN_HASH: `${"c".repeat(64)},${"d".repeat(64)}` });
    expect(hashes.get("c".repeat(64))).toBe("mel-legal-ops");
    expect(hashes.get("d".repeat(64))).toBe("mel-legal-ops");
  });

  it("writes the audit row under the bot's own agent id", async () => {
    const audits: { command: string; args: Record<string, unknown> }[] = [];
    const config = { store: { call: async (command: string, args: Record<string, unknown>) => { audits.push({ command, args }); return {}; } } } as unknown as McpAuthContext["config"];
    await expect(executeMcpTool("baca_handover", {}, ctx("mel-people-ops", config), NOW)).rejects.toThrow(/Akses ditolak/);
    pull();
    await executeMcpTool("baca_medify", { date: "2026-12-01" }, ctx("mel-people-ops", config), NOW);
    expect(audits.map((row) => row.args)).toEqual([
      expect.objectContaining({ agentId: "mel-people-ops", tool: "baca_handover", authorization: "denied", authMode: "agent_token" }),
      expect.objectContaining({ agentId: "mel-people-ops", tool: "baca_medify", authorization: "allowed", authMode: "agent_token" }),
    ]);
    expect(JSON.stringify(audits)).not.toContain("synthetic");
  });
});

describe("mcp-agent-token script", () => {
  const dashboard = join(import.meta.dirname, "..");

  it("names the same env vars as the server", () => {
    const source = readFileSync(join(dashboard, "scripts/mcp-agent-token.mjs"), "utf8");
    for (const [id, envName] of Object.entries(OPS_BOT_TOKEN_ENV)) {
      expect(source).toContain(id);
      expect(source).toContain(envName);
    }
  });

  it("prints a token and the matching SHA-256, and refuses an unknown id", () => {
    const ok = spawnSync(process.execPath, ["scripts/mcp-agent-token.mjs", "mel-media-ops"], { cwd: dashboard, encoding: "utf8" });
    expect(ok.status).toBe(0);
    const token = /token:\s*(\S+)/.exec(ok.stdout)?.[1];
    const sha256 = /sha256:\s*([a-f0-9]{64})/.exec(ok.stdout)?.[1];
    expect(token && sha256).toBeTruthy();
    expect(createHash("sha256").update(token ?? "").digest("hex")).toBe(sha256);
    expect(ok.stdout).toContain("MELINDAOS_MCP_MEL_MEDIA_OPS_TOKEN_HASH");
    const bad = spawnSync(process.execPath, ["scripts/mcp-agent-token.mjs", "director-legacy"], { cwd: dashboard, encoding: "utf8" });
    expect(bad.status).not.toBe(0);
    expect(bad.stdout).not.toMatch(/token:/);
  });
});
