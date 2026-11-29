import { composeFullExecutiveBrief } from "../composer/compose";
import { detectFacts } from "../composer/facts";
import { readSatusehatSnapshot } from "../satusehat/satusehat-snapshot-store";
import { satusehatOAuthConfigured } from "../satusehat/satusehat-oauth-client";
import { pullAndStoreSatusehatSnapshot } from "../satusehat/satusehat-sync-api";
import { submitDailyDocument, type DailyDocumentReceipt } from "../daily/daily-documents";
import { canonicalHash } from "../director/director-store";
import type { DirectorAuthConfiguration } from "../director/director-auth";
import { wibDate } from "../director/director-data";
import type { Instruction, InstructionAction } from "../director/director-instructions";
import { logError } from "../log";
import type { MedifySnapshot } from "../medify/medify-snapshot-contract";
import { readMedifySnapshot } from "../medify/medify-snapshot-store";
import { composeNewsEdition } from "../news/news-composer";
import type { ScheduleItemInput } from "../tasks/contract";
import { listSchedule, replaceSchedule, vaultLedger } from "../tasks/store";
import { buildEnrichedScheduleForRole } from "./fallbacks";
import { readScheduleOverrides } from "./schedule-overrides";
import {
  VAULT_TASKS,
  applyRule39,
  formatFeedbackNote,
  type VaultTaskStatus,
} from "./task-vault";

export interface VaultFeedbackRequest {
  readonly date?: string;
  readonly taskId: string;
  readonly status: VaultTaskStatus;
  readonly note?: string;
  readonly thirdPartyName?: string;
  readonly pic?: readonly string[];
  readonly actorRole: string;
  readonly actorLabel: string;
  readonly scheduleSlotId?: string | null;
  /** Caller-chosen id kept across retries: the same id stores one row, and the same id with other content is refused. */
  readonly requestId?: string;
}

export interface VaultFeedbackResult {
  readonly taskId: string;
  readonly requestedStatus: VaultTaskStatus;
  readonly resolvedStatus: VaultTaskStatus;
  readonly rule39Applied: boolean;
  readonly instructionId: string;
}

function isExecutiveRole(role: string): boolean {
  const upper = role.toUpperCase();
  return upper === "DIRECTOR" || upper === "VICE_DIRECTOR";
}

function actionForStatus(status: VaultTaskStatus): InstructionAction {
  switch (status) {
    case "selesai":
      return "done";
    case "pending_pihak_ketiga":
      return "defer";
    case "butuh_keputusan_direktur":
      return "escalate";
    case "menunggu_verifikasi_novia":
      return "request_update";
    case "berjalan":
    default:
      return "approve";
  }
}

export async function submitVaultTaskFeedback(
  config: DirectorAuthConfiguration,
  input: VaultFeedbackRequest
): Promise<VaultFeedbackResult> {
  const task = VAULT_TASKS.find((t) => t.id === input.taskId);
  if (!task) {
    throw new Error(`Tugas '${input.taskId}' tidak ditemukan di Task Vault.`);
  }

  const executive = isExecutiveRole(input.actorRole);
  const resolvedStatus = applyRule39(input.status, executive);
  const rule39Applied = resolvedStatus !== input.status;

  const formattedNote = formatFeedbackNote({
    status: resolvedStatus,
    executive,
    thirdPartyName: input.thirdPartyName ?? task.thirdPartyName,
    text:
      input.note?.trim() ||
      (rule39Applied
        ? "Dilaporkan selesai oleh staf; menunggu verifikasi dr. Novia (Rule #39)."
        : `Status diperbarui menjadi ${resolvedStatus}.`),
  });

  const picList = input.pic && input.pic.length > 0 ? [...input.pic] : [...task.pic];
  const instructionPayload = {
    reportDate: input.date ?? wibDate(),
    section: "followUps" as const,
    itemId: task.id,
    itemTitle: task.title.slice(0, 140),
    urgent: task.priority === "P0",
    action: actionForStatus(resolvedStatus),
    deadline: null,
    pic: picList.slice(0, 8),
    note: formattedNote,
    decisionOptionId: resolvedStatus === "selesai" ? "OPT-DONE" : null,
    decisionLabel: resolvedStatus,
    scheduleItemId: input.scheduleSlotId ?? null,
  };

  const { instruction } = await config.store.call<{ instruction: Instruction }>(
    "create",
    {
      ...instructionPayload,
      reviewerId: input.actorLabel,
      key: input.requestId ? `vault-${task.id}-req-${input.requestId}` : `vault-${task.id}-${Date.now()}`,
      requestHash: canonicalHash(instructionPayload),
    },
    "melinda_director_instructions"
  );

  return {
    taskId: task.id,
    requestedStatus: input.status,
    resolvedStatus,
    rule39Applied,
    instructionId: instruction.id,
  };
}

export { buildEnrichedScheduleForRole, buildFallbackBoardSchedule, buildFallbackOfficePlan } from "./fallbacks";

/** `verified`: the schedule was read back, or the store answered with the stored brief or news row for the date. */
export interface SyncStep {
  readonly status: "ok" | "failed";
  readonly verified: boolean;
}

/**
 * failed: no write stored; partial: some writes failed, or the ledger read failed so the writes used the baseline;
 * unverified: every write stored but a check failed; success: all stored and checked.
 */
export type SyncOutcome = "success" | "partial" | "failed" | "unverified";

export function syncOutcome(ledger: SyncStep, writes: readonly SyncStep[]): SyncOutcome {
  const failed = writes.filter((step) => step.status === "failed").length;
  if (failed === writes.length) return "failed";
  if (failed > 0 || ledger.status === "failed") return "partial";
  return writes.every((step) => step.verified) ? "success" : "unverified";
}

const FAILED_STEP: SyncStep = { status: "failed", verified: false };

export interface SyncTodayResult {
  readonly date: string;
  readonly outcome: SyncOutcome;
  readonly steps: { readonly ledger: SyncStep; readonly schedule: SyncStep; readonly brief: SyncStep; readonly news: SyncStep };
  readonly scheduleCount: number;
  readonly openTasksCount: number;
  readonly thirdPartyCount: number;
  readonly waitingNoviaCount: number;
  readonly briefComposed: boolean;
  readonly newsComposed: boolean;
}

/** The Director's day as stored schedule rows; the sync and a confirmed schedule change both write it this way. */
export function directorScheduleItems(slots: ReturnType<typeof buildEnrichedScheduleForRole>["slots"]): ScheduleItemInput[] {
  return slots.map((slot) => ({
    start: slot.startTime,
    end: slot.endTime,
    title: slot.title.slice(0, 120),
    place: "RSIA Melinda DHAI",
    pic: [...slot.participants].slice(0, 8),
    topic: slot.combinedTopicSummary.slice(0, 280),
  }));
}

export async function syncTodayAllPages(
  config: DirectorAuthConfiguration,
  date = wibDate(),
  snapshot: MedifySnapshot | null = null
): Promise<SyncTodayResult> {
  // Callers that do not hold the Medify snapshot (the route, Melinda chat) get the stored one; without it the
  // republished brief would carry no hospital numbers and replace one that had them.
  snapshot ??= (await readMedifySnapshot(date)).snapshot;
  const nowIso = new Date().toISOString();
  // Without the ledger the schedule and counts fall back to the baseline, so that step is reported as failed.
  let ledger: SyncStep = { status: "ok", verified: true };
  const instructions: Instruction[] = await vaultLedger(config, { now: nowIso }).catch((error: unknown) => {
    logError("sync_today_ledger", error);
    ledger = FAILED_STEP;
    return [];
  });

  const overrides = await readScheduleOverrides(config, date, "direktur");
  const { slots, tasks } = buildEnrichedScheduleForRole(date, "direktur", instructions, overrides);
  const scheduleItems = directorScheduleItems(slots);

  let schedule: SyncStep = FAILED_STEP;
  try {
    await replaceSchedule(config, { date, items: scheduleItems, producer: "melinda-sync-today" });
    schedule = { status: "ok", verified: await scheduleReadBack(config, date, scheduleItems) };
  } catch (error) {
    logError("sync_today_replace_schedule", error);
  }

  const satusehatRead = await readSatusehatSnapshot(date);
  let satusehatSnapshot = satusehatRead.snapshot;
  // Best effort: when today's SATUSEHAT pull is missing, the manual sync fetches it so the brief matches the cron cycle.
  if (satusehatRead.status !== "current" && date === wibDate() && satusehatOAuthConfigured()) {
    try {
      satusehatSnapshot = (await pullAndStoreSatusehatSnapshot({ config, producerId: "melinda-sync-today", keyPrefix: "satusehat-sync" })).snapshot;
    } catch (error) {
      logError("sync_today_satusehat", error);
    }
  }
  const facts = snapshot ? detectFacts(snapshot, satusehatSnapshot) : [];
  const brief = composeFullExecutiveBrief({
    date,
    snapshot,
    satusehatSnapshot,
    facts,
    narrative: null,
    instructions,
    roleId: "direktur",
    overrides,
  });

  let briefStep: SyncStep = FAILED_STEP;
  try {
    const receipt = await submitDailyDocument(config, "management_brief", {
      producerId: "melinda-sync-today",
      // Keyed by content: a retried sync that composes the same brief stores no second revision.
      key: `sync-brief-${date}-${canonicalHash(brief).slice(0, 16)}`,
      date,
      payload: brief,
    });
    briefStep = { status: "ok", verified: storedReceipt(receipt, date, brief) };
  } catch (error) {
    logError("sync_today_brief", error);
  }

  const edition = composeNewsEdition({ date, snapshot, instructions, overrides });
  let newsStep: SyncStep = FAILED_STEP;
  try {
    const receipt = await submitDailyDocument(config, "news_edition", {
      producerId: "melinda-sync-today",
      key: `sync-news-${date}-${canonicalHash(edition).slice(0, 16)}`,
      date,
      payload: edition,
    });
    newsStep = { status: "ok", verified: storedReceipt(receipt, date, edition) };
  } catch (error) {
    logError("sync_today_news", error);
  }

  const openTasks = tasks.filter((t) => t.status !== "selesai");
  return {
    date,
    outcome: syncOutcome(ledger, [schedule, briefStep, newsStep]),
    steps: { ledger, schedule, brief: briefStep, news: newsStep },
    scheduleCount: schedule.status === "ok" ? scheduleItems.length : 0,
    openTasksCount: openTasks.length,
    thirdPartyCount: openTasks.filter((t) => t.status === "pending_pihak_ketiga").length,
    waitingNoviaCount: openTasks.filter((t) => t.status === "menunggu_verifikasi_novia").length,
    briefComposed: briefStep.status === "ok",
    newsComposed: newsStep.status === "ok",
  };
}

/** Every written row must be back in the stored day; the store may also keep older rows that instructions link to. */
export async function scheduleReadBack(config: DirectorAuthConfiguration, date: string, written: readonly ScheduleItemInput[]): Promise<boolean> {
  try {
    const { items } = await listSchedule(config, { date });
    if (!Array.isArray(items)) return false;
    const stored = new Set(items.map((row) => `${row.start}|${row.title}`));
    return written.every((row) => stored.has(`${row.start}|${row.title}`));
  } catch (error) {
    logError("sync_today_schedule_read_back", error);
    return false;
  }
}

/** The store answered with a row for this date that holds exactly the payload sent. */
function storedReceipt(receipt: DailyDocumentReceipt | null | undefined, date: string, payload: unknown): boolean {
  return Boolean(receipt?.id) && receipt?.date === date && receipt?.payloadHash === canonicalHash(payload);
}
