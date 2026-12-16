import { NextRequest, NextResponse } from "next/server";
import { estateRoute } from "@/lib/estate-route";
import { resolveActiveSession } from "@/lib/session-server";
import { getDatabase } from "@/lib/db-storage";
import {
  APP_VERSION,
  BACKUP_FORMAT_VERSION,
  countBackupRecords,
  DB_SCHEMA_VERSION,
  getBackupMaxBytes,
  getEstateAppId,
  getEstateId,
} from "@/lib/backup-restore";
import { listBackupAudit } from "@/lib/backup-audit";

export const GET = estateRoute(async function GET(request: NextRequest) {
  const session = resolveActiveSession(request);
  if (!session) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json({ error: "Only an administrator can access backups." }, { status: 403 });
  }

  const db = getDatabase();
  const { recordCounts, totalRecords } = countBackupRecords(db);
  const history = await listBackupAudit(30);

  return NextResponse.json(
    {
      appId: getEstateAppId(),
      estateId: getEstateId(),
      backupFormatVersion: BACKUP_FORMAT_VERSION,
      schemaVersion: DB_SCHEMA_VERSION,
      appVersion: APP_VERSION,
      maxUploadBytes: getBackupMaxBytes(),
      currentTotalRecords: totalRecords,
      currentRecordCounts: recordCounts,
      history,
    },
    { headers: { "Cache-Control": "private, no-store" } }
  );
});
