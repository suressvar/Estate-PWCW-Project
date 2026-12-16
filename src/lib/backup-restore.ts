import { createHash, randomUUID } from "node:crypto";
import type { EstateDatabase } from "@/types/storage";
import { getDatabase, markResetSnapshot, saveDatabase, withTransaction } from "./db-storage";
import { emptyDatabaseState } from "./storage/defaults";

export const BACKUP_FORMAT_VERSION = "1.0.0";
export const DB_SCHEMA_VERSION = "2026.12";
export const APP_VERSION = "0.1.0";

export function getEstateAppId(): string {
  return process.env.ESTATE_APP_ID?.trim() || "ranga-estates";
}

export function getEstateId(): string {
  return process.env.ESTATE_IDENTIFIER?.trim() || "ranga-estate-primary";
}

export function getBackupMaxBytes(): number {
  const parsed = Number.parseInt(process.env.ESTATE_BACKUP_MAX_BYTES || "", 10);
  return Number.isFinite(parsed) && parsed >= 1024 * 1024 ? parsed : 25 * 1024 * 1024;
}

export type RestoreMode = "merge" | "update_merge" | "full";

/**
 * All object-array business collections in EstateDatabase.
 * userAccounts is intentionally EXCLUDED so credentials and password hashes
 * are never exported or overwritten by business-data backups.
 */
export const BUSINESS_OBJECT_COLLECTIONS = [
  "plots",
  "crops",
  "plotCrops",
  "fertilizerLogs",
  "dieselLogs",
  "machineryLogs",
  "laborLogs",
  "productionLogs",
  "salesLogs",
  "generalPurchaseLogs",
  "employeeRoles",
  "employees",
  "attendance",
  "wages",
  "leaves",
  "expenseUnits",
  "feedPurchases",
  "medicinePurchases",
  "vaccinePurchases",
  "otherVouchers",
  "otherSales",
  "feedInventory",
  "medicineInventory",
  "vaccineInventory",
  "stockValuations",
  "ledgerGroups",
  "expenseLedgers",
  "parties",
  "godownItems",
  "godownMovements",
  "dailyLogs",
  "cropCycles",
  "cropExpenses",
  "cropIncomes",
  "workers",
  "workerAttendances",
  "workerActivityLogs",
  "wageEntries",
  "machines",
  "machineUsageLogs",
  "generalExpenses",
  "pettyCashLedger",
  "operationItems",
  "operationStockHistory",
] as const;

export const BUSINESS_STRING_COLLECTIONS = [
  "cropCategories",
  "groupTypes",
  "purchaseCategories",
  "salesCategories",
] as const;

export type BusinessObjectCollection = (typeof BUSINESS_OBJECT_COLLECTIONS)[number];
export type BusinessStringCollection = (typeof BUSINESS_STRING_COLLECTIONS)[number];

const ALLOWED_DATA_KEYS = new Set<string>([
  "referenceCounters",
  ...BUSINESS_OBJECT_COLLECTIONS,
  ...BUSINESS_STRING_COLLECTIONS,
]);

const DANGEROUS_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export interface EstateBackupPayload {
  referenceCounters?: Record<string, number>;
  [key: string]: unknown;
}

export interface EstateBackupDocument {
  appId: string;
  estateId: string;
  backupFormatVersion: string;
  schemaVersion: string;
  appVersion: string;
  backupId: string;
  createdAt: string;
  recordCounts: Record<string, number>;
  totalRecords: number;
  checksumAlgorithm: "sha256";
  checksum: string;
  data: EstateBackupPayload;
}

export interface RelationshipIssue {
  collection: string;
  recordId: string;
  field: string;
  missingTarget: string;
  missingId: string;
}

export interface ModeImpact {
  toInsert: number;
  toUpdate: number;
  toSkip: number;
  toRemove: number;
  totalAfter: number;
}

export interface BackupValidationResult {
  valid: boolean;
  errors: string[];
  warnings: string[];
  metadata: {
    appId: string;
    estateId: string;
    backupFormatVersion: string;
    schemaVersion: string;
    appVersion: string;
    backupId: string;
    createdAt: string;
    totalRecords: number;
    recordCounts: Record<string, number>;
    checksumVerified: boolean;
  } | null;
  duplicates: { collection: string; id: string }[];
  invalidRelationships: RelationshipIssue[];
  impactByMode: Record<RestoreMode, ModeImpact> | null;
}

export class BackupValidationError extends Error {}
export class RestoreInProgressError extends Error {}

let activeRestoreLock = false;

export function assertNoDangerousKeys(value: unknown, path = "root"): void {
  if (!value || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) {
      assertNoDangerousKeys(value[i], `${path}[${i}]`);
    }
    return;
  }
  const record = value as Record<string, unknown>;
  for (const key of Object.keys(record)) {
    if (DANGEROUS_KEYS.has(key)) {
      throw new BackupValidationError(`Disallowed property "${key}" at ${path}.`);
    }
    assertNoDangerousKeys(record[key], `${path}.${key}`);
  }
}

export function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(obj[k])}`).join(",")}}`;
}

export function computeDataChecksum(data: EstateBackupPayload): string {
  return createHash("sha256").update(canonicalJson(data), "utf8").digest("hex");
}

export function generateBackupFilename(appId = getEstateAppId(), now = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  const stamp = [
    now.getUTCFullYear(),
    pad(now.getUTCMonth() + 1),
    pad(now.getUTCDate()),
  ].join("-") + "-" + [pad(now.getUTCHours()), pad(now.getUTCMinutes()), pad(now.getUTCSeconds())].join("");
  const safeApp = appId.replace(/[^a-z0-9_-]/gi, "-").toLowerCase();
  return `${safeApp}-backup-${stamp}.json`;
}

export function countBackupRecords(data: Partial<EstateDatabase> | EstateBackupPayload): {
  recordCounts: Record<string, number>;
  totalRecords: number;
} {
  const recordCounts: Record<string, number> = {};
  let totalRecords = 0;
  for (const key of BUSINESS_OBJECT_COLLECTIONS) {
    const arr = Array.isArray(data[key]) ? data[key] : [];
    recordCounts[key] = arr.length;
    totalRecords += arr.length;
  }
  for (const key of BUSINESS_STRING_COLLECTIONS) {
    const arr = Array.isArray(data[key]) ? data[key] : [];
    recordCounts[key] = arr.length;
  }
  return { recordCounts, totalRecords };
}

export function createBackupDocument(db = getDatabase(), now = new Date()): EstateBackupDocument {
  const data: EstateBackupPayload = {};

  if (db.referenceCounters && typeof db.referenceCounters === "object" && !Array.isArray(db.referenceCounters)) {
    data.referenceCounters = structuredClone(db.referenceCounters);
  } else {
    data.referenceCounters = {};
  }

  for (const key of BUSINESS_OBJECT_COLLECTIONS) {
    const items = db[key];
    data[key] = Array.isArray(items) ? structuredClone(items) : [];
  }
  for (const key of BUSINESS_STRING_COLLECTIONS) {
    const items = db[key];
    data[key] = Array.isArray(items) ? [...items] : [...(emptyDatabaseState[key] || [])];
  }

  const { recordCounts, totalRecords } = countBackupRecords(data);
  const checksum = computeDataChecksum(data);

  return {
    appId: getEstateAppId(),
    estateId: getEstateId(),
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    schemaVersion: DB_SCHEMA_VERSION,
    appVersion: APP_VERSION,
    backupId: `bkp_${randomUUID()}`,
    createdAt: now.toISOString(),
    recordCounts,
    totalRecords,
    checksumAlgorithm: "sha256",
    checksum,
    data,
  };
}

function getRecordKey(collection: BusinessObjectCollection, item: unknown): string | null {
  if (!item || typeof item !== "object") return null;
  const rec = item as Record<string, unknown>;
  if (typeof rec.id === "string" && rec.id.trim()) return rec.id;
  if (collection === "operationStockHistory" && rec.item && typeof rec.item === "object") {
    const inner = rec.item as Record<string, unknown>;
    if (typeof inner.id === "string" && typeof rec.date === "string") {
      return `${inner.id}:${rec.date}:${Boolean(rec.removed)}`;
    }
  }
  return null;
}

const RELATIONSHIP_RULES: Array<{
  collection: BusinessObjectCollection;
  field: string;
  target: BusinessObjectCollection;
}> = [
  { collection: "plotCrops", field: "plotId", target: "plots" },
  { collection: "plotCrops", field: "cropActivityId", target: "crops" },
  { collection: "cropCycles", field: "plotId", target: "plots" },
  { collection: "cropExpenses", field: "cropCycleId", target: "cropCycles" },
  { collection: "cropIncomes", field: "cropCycleId", target: "cropCycles" },
  { collection: "attendance", field: "employeeId", target: "employees" },
  { collection: "wages", field: "employeeId", target: "employees" },
  { collection: "leaves", field: "employeeId", target: "employees" },
  { collection: "godownMovements", field: "godownItemId", target: "godownItems" },
  { collection: "expenseLedgers", field: "groupId", target: "ledgerGroups" },
  { collection: "workerAttendances", field: "workerId", target: "workers" },
  { collection: "workerActivityLogs", field: "workerId", target: "workers" },
  { collection: "wageEntries", field: "workerId", target: "workers" },
  { collection: "machineUsageLogs", field: "machineId", target: "machines" },
  { collection: "machineUsageLogs", field: "plotId", target: "plots" },
  { collection: "dailyLogs", field: "plotId", target: "plots" },
];

export function validateBackupDocument(rawInput: unknown, currentDb = getDatabase()): BackupValidationResult {
  const errors: string[] = [];
  const warnings: string[] = [];
  const duplicates: { collection: string; id: string }[] = [];
  const invalidRelationships: RelationshipIssue[] = [];

  try {
    assertNoDangerousKeys(rawInput);
  } catch (error) {
    return {
      valid: false,
      errors: [error instanceof Error ? error.message : "Unsafe JSON payload rejected."],
      warnings: [],
      metadata: null,
      duplicates: [],
      invalidRelationships: [],
      impactByMode: null,
    };
  }

  if (!rawInput || typeof rawInput !== "object" || Array.isArray(rawInput)) {
    return {
      valid: false,
      errors: ["Backup file must be a valid JSON object."],
      warnings: [],
      metadata: null,
      duplicates: [],
      invalidRelationships: [],
      impactByMode: null,
    };
  }

  const doc = rawInput as Record<string, unknown>;
  const appId = typeof doc.appId === "string" ? doc.appId : "";
  const estateId = typeof doc.estateId === "string" ? doc.estateId : "";
  const backupFormatVersion = typeof doc.backupFormatVersion === "string" ? doc.backupFormatVersion : "";
  const schemaVersion = typeof doc.schemaVersion === "string" ? doc.schemaVersion : "";
  const appVersion = typeof doc.appVersion === "string" ? doc.appVersion : "";
  const backupId = typeof doc.backupId === "string" ? doc.backupId : "";
  const createdAt = typeof doc.createdAt === "string" ? doc.createdAt : "";
  const checksum = typeof doc.checksum === "string" ? doc.checksum : "";

  if (!appId || !estateId || !backupFormatVersion || !schemaVersion || !backupId || !createdAt) {
    errors.push("Backup header is missing required metadata fields.");
  }

  if (appId && appId !== getEstateAppId()) {
    errors.push(`Cross-application backup rejected: expected appId "${getEstateAppId()}", received "${appId}".`);
  }
  if (estateId && estateId !== getEstateId()) {
    errors.push(`Cross-estate backup rejected: expected estateId "${getEstateId()}", received "${estateId}".`);
  }

  if (backupFormatVersion && !/^1\.\d+\.\d+$/.test(backupFormatVersion)) {
    errors.push(`Incompatible backup format version "${backupFormatVersion}". Expected 1.x.x.`);
  }
  if (schemaVersion && !/^2026\.\d+$/.test(schemaVersion)) {
    errors.push(`Incompatible database schema version "${schemaVersion}". Expected 2026.x.`);
  }

  if (!doc.data || typeof doc.data !== "object" || Array.isArray(doc.data)) {
    errors.push("Backup payload is missing the 'data' object.");
    return {
      valid: false,
      errors,
      warnings,
      metadata: null,
      duplicates,
      invalidRelationships,
      impactByMode: null,
    };
  }

  const data = doc.data as EstateBackupPayload;
  for (const key of Object.keys(data)) {
    if (key === "userAccounts") {
      errors.push("Backup payload contains disallowed authentication collection 'userAccounts'.");
    } else if (!ALLOWED_DATA_KEYS.has(key)) {
      errors.push(`Backup payload contains unrecognized collection "${key}".`);
    }
  }

  if ("referenceCounters" in data && data.referenceCounters !== undefined) {
    if (!data.referenceCounters || typeof data.referenceCounters !== "object" || Array.isArray(data.referenceCounters)) {
      errors.push("'referenceCounters' must be a plain object.");
    } else {
      for (const [counterKey, val] of Object.entries(data.referenceCounters)) {
        if (typeof val !== "number" || !Number.isFinite(val) || val < 0) {
          errors.push(`Invalid reference counter "${counterKey}".`);
          break;
        }
      }
    }
  }

  const expectedChecksum = computeDataChecksum(data);
  const checksumVerified = doc.checksumAlgorithm === "sha256" && checksum === expectedChecksum;
  if (!checksumVerified) {
    errors.push("Data integrity checksum verification failed. The backup file may be corrupted or modified.");
  }

  for (const key of BUSINESS_OBJECT_COLLECTIONS) {
    if (key in data && !Array.isArray(data[key])) {
      errors.push(`Collection "${key}" must be an array.`);
    } else if (Array.isArray(data[key])) {
      const seen = new Set<string>();
      for (const item of data[key] as unknown[]) {
        if (!item || typeof item !== "object" || Array.isArray(item)) {
          errors.push(`Collection "${key}" contains a non-object record.`);
          break;
        }
        const id = getRecordKey(key, item);
        if (id) {
          if (seen.has(id)) duplicates.push({ collection: key, id });
          seen.add(id);
        }
      }
    }
  }

  for (const key of BUSINESS_STRING_COLLECTIONS) {
    if (key in data && !Array.isArray(data[key])) {
      errors.push(`Category list "${key}" must be an array.`);
    } else if (Array.isArray(data[key])) {
      for (const item of data[key] as unknown[]) {
        if (typeof item !== "string") {
          errors.push(`Category list "${key}" must contain strings only.`);
          break;
        }
      }
    }
  }

  if (duplicates.length > 0) {
    errors.push(`Detected ${duplicates.length} duplicate record ID(s) inside the backup.`);
  }

  // Build ID indexes from backup (and current DB for merge context)
  const backupIds = new Map<BusinessObjectCollection, Set<string>>();
  const currentIds = new Map<BusinessObjectCollection, Set<string>>();
  for (const key of BUSINESS_OBJECT_COLLECTIONS) {
    const bSet = new Set<string>();
    const bArr = Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
    for (const item of bArr) {
      const id = getRecordKey(key, item);
      if (id) bSet.add(id);
    }
    backupIds.set(key, bSet);

    const cSet = new Set<string>();
    const cArr = Array.isArray(currentDb[key]) ? (currentDb[key] as unknown[]) : [];
    for (const item of cArr) {
      const id = getRecordKey(key, item);
      if (id) cSet.add(id);
    }
    currentIds.set(key, cSet);
  }

  for (const rule of RELATIONSHIP_RULES) {
    const rows = Array.isArray(data[rule.collection]) ? (data[rule.collection] as Record<string, unknown>[]) : [];
    const targetBackup = backupIds.get(rule.target) || new Set<string>();
    const targetCurrent = currentIds.get(rule.target) || new Set<string>();
    for (const row of rows) {
      const refVal = row[rule.field];
      if (typeof refVal === "string" && refVal.trim()) {
        if (!targetBackup.has(refVal) && !targetCurrent.has(refVal)) {
          invalidRelationships.push({
            collection: rule.collection,
            recordId: getRecordKey(rule.collection, row) || "unknown",
            field: rule.field,
            missingTarget: rule.target,
            missingId: refVal,
          });
        }
      }
    }
  }

  if (invalidRelationships.length > 0) {
    warnings.push(`Detected ${invalidRelationships.length} record(s) referencing missing parent IDs.`);
  }

  const { recordCounts, totalRecords } = countBackupRecords(data);
  if (typeof doc.totalRecords === "number" && doc.totalRecords !== totalRecords) {
    errors.push(`Record count mismatch: header states ${doc.totalRecords}, actual is ${totalRecords}.`);
  }

  // Compute exact impact for all 3 restoration modes
  let mergeInsert = 0;
  let mergeSkip = 0;
  let updateMergeUpdate = 0;
  let fullRemove = 0;
  let currentTotal = 0;

  for (const key of BUSINESS_OBJECT_COLLECTIONS) {
    const bArr = Array.isArray(data[key]) ? (data[key] as unknown[]) : [];
    const cSet = currentIds.get(key) || new Set<string>();
    const bSet = backupIds.get(key) || new Set<string>();
    currentTotal += Array.isArray(currentDb[key]) ? currentDb[key]!.length : 0;

    for (const item of bArr) {
      const id = getRecordKey(key, item);
      if (id && cSet.has(id)) {
        mergeSkip++;
        updateMergeUpdate++;
      } else {
        mergeInsert++;
      }
    }
    for (const id of cSet) {
      if (!bSet.has(id)) fullRemove++;
    }
  }

  const impactByMode: Record<RestoreMode, ModeImpact> = {
    merge: {
      toInsert: mergeInsert,
      toUpdate: 0,
      toSkip: mergeSkip,
      toRemove: 0,
      totalAfter: currentTotal + mergeInsert,
    },
    update_merge: {
      toInsert: mergeInsert,
      toUpdate: updateMergeUpdate,
      toSkip: 0,
      toRemove: 0,
      totalAfter: currentTotal + mergeInsert,
    },
    full: {
      toInsert: mergeInsert,
      toUpdate: updateMergeUpdate,
      toSkip: 0,
      toRemove: fullRemove,
      totalAfter: totalRecords,
    },
  };

  return {
    valid: errors.length === 0,
    errors,
    warnings,
    metadata: {
      appId,
      estateId,
      backupFormatVersion,
      schemaVersion,
      appVersion,
      backupId,
      createdAt,
      totalRecords,
      recordCounts,
      checksumVerified,
    },
    duplicates,
    invalidRelationships,
    impactByMode,
  };
}

export interface RestoreSummary {
  backupId: string;
  mode: RestoreMode;
  inserted: number;
  updated: number;
  skipped: number;
  removed: number;
  totalRecordsAfter: number;
  recoverySnapshotSaved: boolean;
  preservedUserAccounts: number;
}

export function applyBackupRestoration(rawInput: unknown, mode: RestoreMode): RestoreSummary {
  if (activeRestoreLock) {
    throw new RestoreInProgressError("Another restoration operation is already in progress. Try again shortly.");
  }

  activeRestoreLock = true;
  try {
    return withTransaction(() => {
      const currentDb = getDatabase();
      const validation = validateBackupDocument(rawInput, currentDb);
      if (!validation.valid || !validation.metadata || !validation.impactByMode) {
        throw new BackupValidationError(validation.errors[0] || "Backup validation failed.");
      }
      if (mode === "full") {
        // In full restore, all foreign keys must resolve inside the backup itself.
        const backupData = (rawInput as EstateBackupDocument).data;
        const backupIds = new Map<BusinessObjectCollection, Set<string>>();
        for (const key of BUSINESS_OBJECT_COLLECTIONS) {
          const bSet = new Set<string>();
          const arr = Array.isArray(backupData[key]) ? (backupData[key] as unknown[]) : [];
          for (const item of arr) {
            const id = getRecordKey(key, item);
            if (id) bSet.add(id);
          }
          backupIds.set(key, bSet);
        }
        for (const rule of RELATIONSHIP_RULES) {
          const rows = Array.isArray(backupData[rule.collection]) ? (backupData[rule.collection] as Record<string, unknown>[]) : [];
          const targetSet = backupIds.get(rule.target) || new Set<string>();
          for (const row of rows) {
            const refVal = row[rule.field];
            if (typeof refVal === "string" && refVal.trim() && !targetSet.has(refVal)) {
              throw new BackupValidationError(
                `Cannot perform Full Restore: ${rule.collection} record "${getRecordKey(rule.collection, row) || "unknown"}" references missing ${rule.target} "${refVal}".`
              );
            }
          }
        }
      } else if (validation.invalidRelationships.length > 0) {
        const first = validation.invalidRelationships[0];
        throw new BackupValidationError(
          `Cannot restore: ${first.collection} record "${first.recordId}" references missing ${first.missingTarget} "${first.missingId}".`
        );
      }

      const backupData = (rawInput as EstateBackupDocument).data;
      const preservedUsers = Array.isArray(currentDb.userAccounts) ? structuredClone(currentDb.userAccounts) : [];
      const nextDb: EstateDatabase = structuredClone(currentDb);
      nextDb.userAccounts = preservedUsers;

      // Always save an independent pre-restoration snapshot in public.estate_reset_history.
      markResetSnapshot();

      if (mode === "full") {
        const blank = structuredClone(emptyDatabaseState);
        for (const key of BUSINESS_OBJECT_COLLECTIONS) {
          (nextDb as unknown as Record<string, unknown>)[key] = Array.isArray(backupData[key])
            ? structuredClone(backupData[key])
            : blank[key];
        }
        for (const key of BUSINESS_STRING_COLLECTIONS) {
          (nextDb as unknown as Record<string, unknown>)[key] = Array.isArray(backupData[key])
            ? [...(backupData[key] as string[])]
            : [...(blank[key] || [])];
        }
        nextDb.referenceCounters =
          backupData.referenceCounters && typeof backupData.referenceCounters === "object"
            ? structuredClone(backupData.referenceCounters)
            : {};
      } else {
        for (const key of BUSINESS_OBJECT_COLLECTIONS) {
          const existing = Array.isArray(currentDb[key]) ? (structuredClone(currentDb[key]) as unknown[]) : [];
          const incoming = Array.isArray(backupData[key]) ? (structuredClone(backupData[key]) as unknown[]) : [];
          const indexById = new Map<string, number>();
          for (let i = 0; i < existing.length; i++) {
            const id = getRecordKey(key, existing[i]);
            if (id) indexById.set(id, i);
          }
          for (const item of incoming) {
            const id = getRecordKey(key, item);
            if (id && indexById.has(id)) {
              if (mode === "update_merge") {
                existing[indexById.get(id)!] = item;
              }
            } else {
              existing.push(item);
              if (id) indexById.set(id, existing.length - 1);
            }
          }
          (nextDb as unknown as Record<string, unknown>)[key] = existing;
        }
        for (const key of BUSINESS_STRING_COLLECTIONS) {
          const existing = Array.isArray(currentDb[key]) ? (currentDb[key] as string[]) : [];
          const incoming = Array.isArray(backupData[key]) ? (backupData[key] as string[]) : [];
          (nextDb as unknown as Record<string, unknown>)[key] = [...new Set([...existing, ...incoming])];
        }
        const mergedCounters: Record<string, number> = { ...(currentDb.referenceCounters || {}) };
        for (const [k, v] of Object.entries(backupData.referenceCounters || {})) {
          mergedCounters[k] = Math.max(mergedCounters[k] || 0, v);
        }
        nextDb.referenceCounters = mergedCounters;
      }

      // Post-restore integrity verification before commit
      const { totalRecords: totalAfter } = countBackupRecords(nextDb);
      const expectedTotal = validation.impactByMode[mode].totalAfter;
      if (totalAfter !== expectedTotal) {
        throw new Error(`Post-restoration verification failed: expected ${expectedTotal} records, found ${totalAfter}.`);
      }
      if ((nextDb.userAccounts?.length || 0) !== preservedUsers.length) {
        throw new Error("Post-restoration verification failed: administrator/user accounts were altered.");
      }

      Object.assign(currentDb, nextDb);
      saveDatabase(currentDb);

      const impact = validation.impactByMode[mode];
      return {
        backupId: validation.metadata.backupId,
        mode,
        inserted: impact.toInsert,
        updated: impact.toUpdate,
        skipped: impact.toSkip,
        removed: impact.toRemove,
        totalRecordsAfter: totalAfter,
        recoverySnapshotSaved: true,
        preservedUserAccounts: preservedUsers.length,
      };
    });
  } finally {
    activeRestoreLock = false;
  }
}
