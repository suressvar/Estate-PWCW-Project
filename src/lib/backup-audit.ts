import { randomUUID } from "node:crypto";
import { getEstatePool } from "./storage/pool";

export type BackupOperationType =
  | "BACKUP_CREATE"
  | "BACKUP_DOWNLOAD"
  | "BACKUP_VALIDATE"
  | "RESTORE_MERGE"
  | "RESTORE_UPDATE_MERGE"
  | "RESTORE_FULL";

export interface BackupAuditEntry {
  id: string;
  backupId: string;
  operationType: BackupOperationType;
  performedBy: string;
  performedAt: string;
  fileSizeBytes: number;
  totalRecords: number;
  recordCounts: Record<string, number>;
  restorationMode: string | null;
  status: "SUCCESS" | "FAILED";
  errorSummary: string | null;
}

const CREATE_AUDIT_TABLE_SQL = `
  CREATE TABLE IF NOT EXISTS public.estate_backup_history (
    id text PRIMARY KEY,
    backup_id text NOT NULL,
    operation_type text NOT NULL CHECK (operation_type IN ('BACKUP_CREATE', 'BACKUP_DOWNLOAD', 'BACKUP_VALIDATE', 'RESTORE_MERGE', 'RESTORE_UPDATE_MERGE', 'RESTORE_FULL')),
    performed_by text NOT NULL,
    performed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    file_size_bytes bigint NOT NULL DEFAULT 0 CHECK (file_size_bytes >= 0),
    total_records integer NOT NULL DEFAULT 0 CHECK (total_records >= 0),
    record_counts jsonb NOT NULL DEFAULT '{}'::jsonb,
    restoration_mode text,
    status text NOT NULL CHECK (status IN ('SUCCESS', 'FAILED')),
    error_summary text
  );
`;

const memoryAuditFallback: BackupAuditEntry[] = [];

export async function recordBackupAudit(entry: Omit<BackupAuditEntry, "id" | "performedAt">): Promise<BackupAuditEntry> {
  const id = `aud_${randomUUID()}`;
  const performedAt = new Date().toISOString();
  const safeError = entry.errorSummary ? entry.errorSummary.slice(0, 500) : null;

  if (process.env.DATABASE_URL) {
    try {
      const sql = getEstatePool();
      await sql.unsafe(CREATE_AUDIT_TABLE_SQL);
      await sql`
        INSERT INTO public.estate_backup_history (
          id, backup_id, operation_type, performed_by, performed_at,
          file_size_bytes, total_records, record_counts, restoration_mode, status, error_summary
        ) VALUES (
          ${id},
          ${entry.backupId},
          ${entry.operationType},
          ${entry.performedBy},
          ${performedAt}::timestamptz,
          ${entry.fileSizeBytes},
          ${entry.totalRecords},
          ${sql.json(entry.recordCounts)},
          ${entry.restorationMode},
          ${entry.status},
          ${safeError}
        )
      `;
      return { ...entry, id, performedAt, errorSummary: safeError };
    } catch {
      // Fall back to in-memory audit log in unit-test environments without PostgreSQL.
    }
  }

  const record: BackupAuditEntry = { ...entry, id, performedAt, errorSummary: safeError };
  memoryAuditFallback.unshift(record);
  if (memoryAuditFallback.length > 100) memoryAuditFallback.length = 100;
  return record;
}

export async function listBackupAudit(limit = 30): Promise<BackupAuditEntry[]> {
  const safeLimit = Math.max(1, Math.min(limit, 100));
  if (process.env.DATABASE_URL) {
    try {
      const sql = getEstatePool();
      await sql.unsafe(CREATE_AUDIT_TABLE_SQL);
      const rows = await sql<{
        id: string;
        backup_id: string;
        operation_type: BackupOperationType;
        performed_by: string;
        performed_at: string | Date;
        file_size_bytes: string | number;
        total_records: number;
        record_counts: Record<string, number>;
        restoration_mode: string | null;
        status: "SUCCESS" | "FAILED";
        error_summary: string | null;
      }[]>`
        SELECT
          id, backup_id, operation_type, performed_by, performed_at,
          file_size_bytes, total_records, record_counts, restoration_mode, status, error_summary
        FROM public.estate_backup_history
        ORDER BY performed_at DESC
        LIMIT ${safeLimit}
      `;
      return rows.map((row) => ({
        id: row.id,
        backupId: row.backup_id,
        operationType: row.operation_type,
        performedBy: row.performed_by,
        performedAt: row.performed_at instanceof Date ? row.performed_at.toISOString() : String(row.performed_at),
        fileSizeBytes: Number(row.file_size_bytes),
        totalRecords: Number(row.total_records),
        recordCounts: row.record_counts || {},
        restorationMode: row.restoration_mode,
        status: row.status,
        errorSummary: row.error_summary,
      }));
    } catch {
      // Fall back to in-memory audit log if PostgreSQL is unavailable.
    }
  }

  return memoryAuditFallback.slice(0, safeLimit);
}
