import { NextRequest, NextResponse } from "next/server";
import { estateRoute } from "@/lib/estate-route";
import { authenticateCredentials } from "@/lib/auth";
import { findActiveUserAccount } from "@/lib/users-data";
import { resolveActiveSession } from "@/lib/session-server";
import { readLimitedBody, RequestSizeError } from "@/lib/request-body";
import {
  applyBackupRestoration,
  BackupValidationError,
  getBackupMaxBytes,
  RestoreInProgressError,
  type RestoreMode,
} from "@/lib/backup-restore";
import { recordBackupAudit, type BackupOperationType } from "@/lib/backup-audit";

const RESTORE_MODES = new Set<RestoreMode>(["merge", "update_merge", "full"]);
const restoreAttempts = new Map<string, { count: number; until: number }>();

function modeToAuditOp(mode: RestoreMode): BackupOperationType {
  if (mode === "merge") return "RESTORE_MERGE";
  if (mode === "update_merge") return "RESTORE_UPDATE_MERGE";
  return "RESTORE_FULL";
}

export const POST = estateRoute(async function POST(request: NextRequest) {
  const session = resolveActiveSession(request);
  if (!session) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json({ error: "Only an administrator can restore estate backups." }, { status: 403 });
  }

  const now = Date.now();
  const rateKey = session.username.toLowerCase();
  const prevRate = restoreAttempts.get(rateKey);
  if (prevRate && prevRate.until > now && prevRate.count >= 10) {
    return NextResponse.json(
      { error: "Too many restoration attempts. Try again in 15 minutes." },
      { status: 429 }
    );
  }
  restoreAttempts.set(rateKey, {
    count: prevRate && prevRate.until > now ? prevRate.count + 1 : 1,
    until: prevRate && prevRate.until > now ? prevRate.until : now + 15 * 60 * 1000,
  });

  let fileSizeBytes = 0;
  let mode: RestoreMode = "merge";
  let backupId = "unknown";

  try {
    const raw = await readLimitedBody(request, getBackupMaxBytes());
    fileSizeBytes = Buffer.byteLength(raw, "utf8");
    const body = JSON.parse(raw) as {
      mode?: unknown;
      backup?: unknown;
      confirm?: unknown;
      confirmPhrase?: unknown;
      adminPassword?: unknown;
    };

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return NextResponse.json({ error: "A valid restoration payload is required." }, { status: 400 });
    }
    if (typeof body.mode !== "string" || !RESTORE_MODES.has(body.mode as RestoreMode)) {
      return NextResponse.json({ error: "Invalid restoration mode." }, { status: 400 });
    }
    mode = body.mode as RestoreMode;
    if (body.confirm !== true) {
      return NextResponse.json({ error: "Explicit restoration confirmation is required." }, { status: 400 });
    }

    if (mode === "full") {
      if (body.confirmPhrase !== "FULL RESTORE") {
        return NextResponse.json(
          { error: 'Type "FULL RESTORE" to confirm full business-data replacement.' },
          { status: 400 }
        );
      }
      const verified = authenticateCredentials(session.username, body.adminPassword, findActiveUserAccount);
      if (!verified || verified.role !== "ADMIN") {
        return NextResponse.json(
          { error: "Administrator password re-authentication failed." },
          { status: 401 }
        );
      }
    }

    const candidate = body.backup as { backupId?: string; totalRecords?: number; recordCounts?: Record<string, number> } | undefined;
    if (candidate && typeof candidate.backupId === "string") {
      backupId = candidate.backupId;
    }

    const summary = applyBackupRestoration(body.backup, mode);

    await recordBackupAudit({
      backupId: summary.backupId,
      operationType: modeToAuditOp(mode),
      performedBy: session.username,
      fileSizeBytes,
      totalRecords: summary.totalRecordsAfter,
      recordCounts: candidate?.recordCounts || {},
      restorationMode: mode,
      status: "SUCCESS",
      errorSummary: null,
    });

    return NextResponse.json(
      { success: true, summary },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof RequestSizeError) {
      return NextResponse.json({ error: "Backup file exceeds the configured upload size limit." }, { status: 413 });
    }
    const status =
      error instanceof RestoreInProgressError
        ? 409
        : error instanceof BackupValidationError || error instanceof SyntaxError
          ? 400
          : 500;
    const message =
      error instanceof SyntaxError
        ? "Invalid JSON restoration payload."
        : error instanceof Error
          ? error.message
          : "Restoration failed. Original database state was preserved.";

    await recordBackupAudit({
      backupId,
      operationType: modeToAuditOp(mode),
      performedBy: session.username,
      fileSizeBytes,
      totalRecords: 0,
      recordCounts: {},
      restorationMode: mode,
      status: "FAILED",
      errorSummary: message,
    }).catch(() => {});

    return NextResponse.json({ success: false, error: message }, { status });
  }
});
