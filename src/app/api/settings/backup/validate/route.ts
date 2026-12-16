import { NextRequest, NextResponse } from "next/server";
import { estateRoute } from "@/lib/estate-route";
import { resolveActiveSession } from "@/lib/session-server";
import { readLimitedBody, RequestSizeError } from "@/lib/request-body";
import { getBackupMaxBytes, validateBackupDocument } from "@/lib/backup-restore";
import { recordBackupAudit } from "@/lib/backup-audit";

export const POST = estateRoute(async function POST(request: NextRequest) {
  const session = resolveActiveSession(request);
  if (!session) {
    return NextResponse.json({ error: "Sign in to continue." }, { status: 401 });
  }
  if (session.role !== "ADMIN") {
    return NextResponse.json({ error: "Only an administrator can validate backups." }, { status: 403 });
  }

  try {
    const raw = await readLimitedBody(request, getBackupMaxBytes());
    const fileSizeBytes = Buffer.byteLength(raw, "utf8");
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    const candidate = parsed && typeof parsed === "object" && "backup" in parsed ? parsed.backup : parsed;
    const validation = validateBackupDocument(candidate);

    await recordBackupAudit({
      backupId: validation.metadata?.backupId || "invalid",
      operationType: "BACKUP_VALIDATE",
      performedBy: session.username,
      fileSizeBytes,
      totalRecords: validation.metadata?.totalRecords || 0,
      recordCounts: validation.metadata?.recordCounts || {},
      restorationMode: null,
      status: validation.valid ? "SUCCESS" : "FAILED",
      errorSummary: validation.valid ? null : validation.errors.join("; "),
    });

    return NextResponse.json(
      { fileSizeBytes, ...validation },
      { status: 200, headers: { "Cache-Control": "private, no-store" } }
    );
  } catch (error) {
    if (error instanceof RequestSizeError) {
      return NextResponse.json({ error: "Backup file exceeds the configured upload size limit." }, { status: 413 });
    }
    return NextResponse.json(
      { error: "Uploaded file is not valid UTF-8 JSON." },
      { status: 400 }
    );
  }
});
