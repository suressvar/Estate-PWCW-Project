import { NextRequest, NextResponse } from "next/server";
import { estateRoute } from "@/lib/estate-route";
import { resolveActiveSession } from "@/lib/session-server";
import {
  createBackupDocument,
  generateBackupFilename,
  getEstateAppId,
} from "@/lib/backup-restore";
import { recordBackupAudit } from "@/lib/backup-audit";

export const POST = estateRoute(async function POST(request: NextRequest) {
  const session = resolveActiveSession(request);
  if (!session) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json({ error: "Only an administrator can create backups." }, { status: 403 });
  }

  const download = request.nextUrl.searchParams.get("download") === "1";
  const backup = createBackupDocument();
  const serialized = JSON.stringify(backup, null, 2);
  const fileSizeBytes = Buffer.byteLength(serialized, "utf8");
  const filename = generateBackupFilename(getEstateAppId());

  await recordBackupAudit({
    backupId: backup.backupId,
    operationType: download ? "BACKUP_DOWNLOAD" : "BACKUP_CREATE",
    performedBy: session.username,
    fileSizeBytes,
    totalRecords: backup.totalRecords,
    recordCounts: backup.recordCounts,
    restorationMode: null,
    status: "SUCCESS",
    errorSummary: null,
  });

  if (download) {
    return new NextResponse(serialized, {
      status: 200,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "X-Content-Type-Options": "nosniff",
        "Cache-Control": "private, no-store",
      },
    });
  }

  return NextResponse.json(
    { filename, fileSizeBytes, backup },
    { status: 200, headers: { "Cache-Control": "private, no-store" } }
  );
});
