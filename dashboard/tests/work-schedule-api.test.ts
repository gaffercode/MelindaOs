import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { DirectorAuthConfiguration } from "../lib/director/director-auth";
import {
  buildFallbackBoardSchedule,
  buildFallbackOfficePlan,
  submitVaultTaskFeedback,
  syncOutcome,
  syncTodayAllPages,
} from "../lib/work-schedule/sync-and-feedback";

function makeMockConfig() {
  const calls: { rpc: string; command: string; args: Record<string, unknown> }[] = [];
  const config: DirectorAuthConfiguration = {
    appOrigin: "https://melindaos.rsiamelinda.id",
    store: {
      call: vi.fn(async (command: string, args: Record<string, unknown>, rpc = "melinda_director_instructions") => {
        calls.push({ rpc, command, args });
        if (command === "board") {
          return { instructions: [] };
        }
        if (command === "create") {
          return {
            instruction: {
              id: "IOC-7701",
              ...args,
              status: "dibuat",
              history: [{ status: "dibuat", at: new Date().toISOString(), actor: args.reviewerId ?? "Direktur" }],
              createdAt: new Date().toISOString(),
            },
          };
        }
        if (command === "replace_schedule") {
          return { items: args.items ?? [] };
        }
        if (command === "submit") {
          return {
            replayed: false,
            id: "00000000-0000-4000-8000-000000000001",
            kind: args.kind,
            date: args.date,
            payloadHash: "abc",
            receivedAt: new Date().toISOString(),
          };
        }
        return {};
      }),
    },
  } as unknown as DirectorAuthConfiguration;

  return { config, calls };
}

describe("work-schedule-api & sync-and-feedback", () => {
  it("enforces Rule #39 when operational staff submits status 'selesai'", async () => {
    const { config } = makeMockConfig();
    const res = await submitVaultTaskFeedback(config, {
      date: "2026-11-19",
      taskId: "ACT-2610-01",
      status: "selesai",
      note: "Sudah bersih dan terpasang",
      actorRole: "STRUCTURAL",
      actorLabel: "Ibu Oriza (Kabag Umum)",
    });

    expect(res.resolvedStatus).toBe("menunggu_verifikasi_novia");
    expect(res.rule39Applied).toBe(true);
    expect(res.instructionId).toBe("IOC-7701");
  });

  it("allows Director/Vice Director to close a task as 'selesai'", async () => {
    const { config } = makeMockConfig();
    const res = await submitVaultTaskFeedback(config, {
      date: "2026-11-19",
      taskId: "ACT-2610-01",
      status: "selesai",
      note: "Diverifikasi langsung saat visite",
      actorRole: "VICE_DIRECTOR",
      actorLabel: "dr. Novia (Wadir Operasional)",
    });

    expect(res.resolvedStatus).toBe("selesai");
    expect(res.rule39Applied).toBe(false);
  });

  it("syncTodayAllPages seeds schedule, composes brief & news edition, and returns counts", async () => {
    const { config } = makeMockConfig();
    const result = await syncTodayAllPages(config, "2026-11-19");

    expect(result.date).toBe("2026-11-19");
    expect(result.scheduleCount).toBeGreaterThanOrEqual(8);
    expect(result.openTasksCount).toBeGreaterThanOrEqual(20);
    expect(result.briefComposed).toBe(true);
    expect(result.newsComposed).toBe(true);
  });

  describe("syncTodayAllPages outcome", () => {
    let dir = "";
    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), "melinda-sync-outcome-"));
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));
    beforeEach(() => {
      vi.stubEnv("MELINDAOS_MELINDA_BRIEF_DIR", join(dir, "brief"));
      vi.stubEnv("MELINDAOS_NEWS_EDITION_DIR", join(dir, "news"));
      vi.spyOn(console, "error").mockImplementation(() => undefined);
      vi.spyOn(console, "info").mockImplementation(() => undefined);
    });
    afterEach(() => {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    });

    /** A store that keeps the replaced schedule and can fail or drop named commands. */
    function syncStore(opts: { fail?: string[]; dropOnList?: boolean } = {}) {
      let stored: unknown[] = [];
      return {
        store: {
          call: vi.fn(async (command: string, args: Record<string, unknown>) => {
            if (opts.fail?.includes(command)) throw new Error(`synthetic ${command} failure`);
            if (command === "board" || command === "archive") return { instructions: [], hasMore: false };
            if (command === "schedule_replace") {
              stored = (args.items as unknown[]) ?? [];
              return { date: args.date, count: stored.length };
            }
            if (command === "schedule_list") return { date: args.date, items: opts.dropOnList ? stored.slice(1) : stored };
            return {};
          }),
        },
      } as unknown as DirectorAuthConfiguration;
    }

    it("is success when every step stored and the schedule reads back", async () => {
      const result = await syncTodayAllPages(syncStore(), "2026-11-19");
      expect(result.outcome).toBe("success");
      expect(result.steps.schedule).toEqual({ status: "ok", verified: true });
      expect(result.steps.brief.verified).toBe(true);
    });

    it("is partial and reports no schedule rows when the schedule write fails", async () => {
      const result = await syncTodayAllPages(syncStore({ fail: ["schedule_replace"] }), "2026-11-19");
      expect(result.outcome).toBe("partial");
      expect(result.steps.schedule.status).toBe("failed");
      expect(result.scheduleCount).toBe(0);
      expect(result.briefComposed).toBe(true);
    });

    it("is partial when the Task Vault ledger cannot be read", async () => {
      const result = await syncTodayAllPages(syncStore({ fail: ["board"] }), "2026-11-19");
      expect(result.outcome).toBe("partial");
      expect(result.steps.ledger.status).toBe("failed");
    });

    it("is unverified when the schedule does not read back as written", async () => {
      const result = await syncTodayAllPages(syncStore({ dropOnList: true }), "2026-11-19");
      expect(result.outcome).toBe("unverified");
      expect(result.steps.schedule).toEqual({ status: "ok", verified: false });
    });

    it("is unverified when the read-back itself fails", async () => {
      const result = await syncTodayAllPages(syncStore({ fail: ["schedule_list"] }), "2026-11-19");
      expect(result.outcome).toBe("unverified");
    });
  });

  it("syncOutcome is failed when every write failed, even if the ledger read worked", () => {
    const failed = { status: "failed", verified: false } as const;
    const ok = { status: "ok", verified: true } as const;
    expect(syncOutcome(ok, [failed, failed, failed])).toBe("failed");
    expect(syncOutcome(failed, [failed, failed, failed])).toBe("failed");
    expect(syncOutcome(ok, [ok, failed, ok])).toBe("partial");
    expect(syncOutcome(failed, [ok, ok, ok])).toBe("partial");
    expect(syncOutcome(ok, [ok, { status: "ok", verified: false }, ok])).toBe("unverified");
    expect(syncOutcome(ok, [ok, ok, ok])).toBe("success");
  });

  it("is failed when the schedule, brief and news writes all fail", async () => {
    vi.stubEnv("MELINDAOS_DIRECTOR_STORE", "supabase");
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    const config = {
      store: {
        call: vi.fn(async (command: string) => {
          if (command === "board" || command === "archive") return { instructions: [], hasMore: false };
          throw new Error(`synthetic ${command} failure`);
        }),
      },
    } as unknown as DirectorAuthConfiguration;
    try {
      const result = await syncTodayAllPages(config, "2026-11-19");
      expect(result.outcome).toBe("failed");
      expect(result.briefComposed).toBe(false);
    } finally {
      vi.unstubAllEnvs();
      vi.restoreAllMocks();
    }
  });

  it("builds non-empty fallback schedule and executive office readiness for /arahan and /arahan/persiapan", () => {
    const schedule = buildFallbackBoardSchedule("2026-11-19", []);
    expect(schedule.length).toBeGreaterThanOrEqual(8);
    expect(schedule.some((s) => s.title.toLowerCase().includes("keuangan"))).toBe(true);

    const office = buildFallbackOfficePlan("2026-11-19", []);
    expect(office.events.length).toBeGreaterThanOrEqual(3);
    expect(office.readiness.length).toBeGreaterThanOrEqual(3);
  });
});
