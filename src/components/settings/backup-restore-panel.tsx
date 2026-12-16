"use client";

import { ContentCard } from "@/components/ui/content-card";
import { errorMessage as getErrorMessage } from "@/lib/errors";
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileJson,
  History,
  Lock,
  RefreshCw,
  ShieldAlert,
  Upload,
  XCircle,
} from "lucide-react";
import React, { useCallback, useEffect, useRef, useState } from "react";

type RestoreMode = "merge" | "update_merge" | "full";

interface BackupAuditEntry {
  id: string;
  backupId: string;
  operationType: string;
  performedBy: string;
  performedAt: string;
  fileSizeBytes: number;
  totalRecords: number;
  restorationMode: string | null;
  status: "SUCCESS" | "FAILED";
  errorSummary: string | null;
}

interface BackupOverview {
  appId: string;
  estateId: string;
  backupFormatVersion: string;
  schemaVersion: string;
  maxUploadBytes: number;
  currentTotalRecords: number;
  history: BackupAuditEntry[];
}

interface ValidationResponse {
  valid: boolean;
  fileSizeBytes?: number;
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
  invalidRelationships: { collection: string; recordId: string; field: string; missingTarget: string; missingId: string }[];
  impactByMode: Record<
    RestoreMode,
    { toInsert: number; toUpdate: number; toSkip: number; toRemove: number; totalAfter: number }
  > | null;
}

interface RestoreSummary {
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

function formatBytes(bytes: number): string {
  if (!bytes || bytes < 1024) return `${bytes || 0} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function BackupRestorePanel() {
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [overview, setOverview] = useState<BackupOverview | null>(null);
  const [loadingOverview, setLoadingOverview] = useState(true);
  const [busyAction, setBusyAction] = useState<"create" | "download" | "validate" | "restore" | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [createdInfo, setCreatedInfo] = useState<{
    filename: string;
    fileSizeBytes: number;
    backupId: string;
    totalRecords: number;
    createdAt: string;
    backup: unknown;
  } | null>(null);

  const [uploadedBackup, setUploadedBackup] = useState<unknown | null>(null);
  const [uploadedFilename, setUploadedFilename] = useState<string>("");
  const [validation, setValidation] = useState<ValidationResponse | null>(null);
  const [selectedMode, setSelectedMode] = useState<RestoreMode>("merge");

  const [showConfirmModal, setShowConfirmModal] = useState(false);
  const [adminPassword, setAdminPassword] = useState("");
  const [confirmPhrase, setConfirmPhrase] = useState("");
  const [restoreSummary, setRestoreSummary] = useState<RestoreSummary | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      const res = await fetch("/api/settings/backup", { cache: "no-store" });
      if (!res.ok) return;
      const data = (await res.json()) as BackupOverview;
      setOverview(data);
    } catch {
      // Keep UI usable even if initial overview fetch fails
    } finally {
      setLoadingOverview(false);
    }
  }, []);

  useEffect(() => {
    let active = true;
    fetch("/api/settings/backup", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: BackupOverview | null) => {
        if (active && data) setOverview(data);
      })
      .catch(() => {})
      .finally(() => {
        if (active) setLoadingOverview(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const triggerDownload = (content: string, filename: string) => {
    const blob = new Blob([content], { type: "application/json;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  };

  const handleCreateOrDownload = async (downloadImmediately: boolean) => {
    setBusyAction(downloadImmediately ? "download" : "create");
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch(`/api/settings/backup/create${downloadImmediately ? "?download=1" : ""}`, {
        method: "POST",
      });
      if (!res.ok) {
        const errData = await res.json().catch(() => null);
        throw new Error(errData?.error || "Failed to create JSON backup.");
      }

      if (downloadImmediately) {
        const text = await res.text();
        const disposition = res.headers.get("content-disposition") || "";
        const match = disposition.match(/filename="([^"]+)"/i);
        const filename = match?.[1] || `ranga-estates-backup-${new Date().toISOString().slice(0, 10)}.json`;
        triggerDownload(text, filename);
        setStatusMessage(`Downloaded ${filename} (${formatBytes(text.length)}).`);
      } else {
        const payload = await res.json();
        setCreatedInfo({
          filename: payload.filename,
          fileSizeBytes: payload.fileSizeBytes,
          backupId: payload.backup.backupId,
          totalRecords: payload.backup.totalRecords,
          createdAt: payload.backup.createdAt,
          backup: payload.backup,
        });
        setStatusMessage(
          `Created backup ${payload.backup.backupId} with ${payload.backup.totalRecords} business records.`
        );
      }
      await loadOverview();
    } catch (err) {
      setError(getErrorMessage(err) || "Unable to generate backup.");
    } finally {
      setBusyAction(null);
    }
  };

  const handleFileUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;
    setError(null);
    setStatusMessage(null);
    setRestoreSummary(null);
    setValidation(null);
    setUploadedBackup(null);
    setUploadedFilename(file.name);

    const maxBytes = overview?.maxUploadBytes || 25 * 1024 * 1024;
    if (file.size > maxBytes) {
      setError(`Backup file exceeds maximum allowed size of ${formatBytes(maxBytes)}.`);
      return;
    }

    setBusyAction("validate");
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      setUploadedBackup(parsed);

      const res = await fetch("/api/settings/backup/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ backup: parsed }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) {
        throw new Error(data?.error || "Backup validation request failed.");
      }
      setValidation(data as ValidationResponse);
      await loadOverview();
    } catch (err) {
      setError(err instanceof SyntaxError ? "Selected file is not valid UTF-8 JSON." : getErrorMessage(err));
    } finally {
      setBusyAction(null);
      if (fileInputRef.current) fileInputRef.current.value = "";
    }
  };

  const handleExecuteRestore = async () => {
    if (!uploadedBackup || !validation?.valid) return;
    setBusyAction("restore");
    setError(null);
    setStatusMessage(null);
    try {
      const res = await fetch("/api/settings/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          mode: selectedMode,
          backup: uploadedBackup,
          confirm: true,
          confirmPhrase: selectedMode === "full" ? confirmPhrase : undefined,
          adminPassword: selectedMode === "full" ? adminPassword : undefined,
        }),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok || !data?.success) {
        throw new Error(data?.error || "Restoration failed. Original database state was preserved.");
      }
      setRestoreSummary(data.summary as RestoreSummary);
      setShowConfirmModal(false);
      setAdminPassword("");
      setConfirmPhrase("");
      setStatusMessage("Backup restoration completed and verified.");
      await loadOverview();
    } catch (err) {
      setError(getErrorMessage(err) || "Restoration failed.");
    } finally {
      setBusyAction(null);
    }
  };

  const selectedImpact = validation?.impactByMode?.[selectedMode] || null;
  const nonZeroCounts = validation?.metadata
    ? Object.entries(validation.metadata.recordCounts).filter(([, count]) => count > 0)
    : [];

  return (
    <ContentCard title="JSON Backup & Restoration">
      <div className="space-y-6">
        {/* Privacy Notice */}
        <div className="p-3.5 rounded-xl border border-amber-200 bg-amber-50/60 flex items-start gap-2.5">
          <Lock className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" />
          <p className="text-xs text-amber-950 leading-relaxed">
            <strong>Confidential Business Data:</strong> JSON backups contain estate financial, plot, crop, and workforce
            records (administrator passwords and session secrets are excluded). Store downloaded files securely and never
            share them on public channels.
          </p>
        </div>

        {/* Summary & Primary Actions */}
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {/* Export / Create */}
          <div className="p-4 rounded-xl border border-slate-200/90 bg-slate-50/50 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <div>
                <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                  <FileJson className="w-4 h-4 text-[#174D3C]" />
                  Create &amp; Download Backup
                </h3>
                <p className="text-xs text-slate-500 mt-0.5">
                  {loadingOverview
                    ? "Loading current database summary..."
                    : `${overview?.currentTotalRecords ?? 0} active business records (${overview?.appId ?? "ranga-estates"})`}
                </p>
              </div>
            </div>

            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleCreateOrDownload(false)}
                className="px-3.5 py-2 bg-[#174D3C] hover:bg-[#123d30] disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${busyAction === "create" ? "animate-spin" : ""}`} />
                <span>{busyAction === "create" ? "Creating..." : "Create Backup"}</span>
              </button>

              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => handleCreateOrDownload(true)}
                className="px-3.5 py-2 bg-white hover:bg-slate-100 disabled:opacity-60 text-slate-800 border border-slate-300 text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Download className="w-3.5 h-3.5 text-[#174D3C]" />
                <span>{busyAction === "download" ? "Preparing..." : "Download JSON Backup"}</span>
              </button>
            </div>

            {createdInfo && (
              <div className="p-3 rounded-lg bg-white border border-slate-200 text-xs space-y-1">
                <div className="flex items-center justify-between">
                  <span className="font-semibold text-slate-800">{createdInfo.filename}</span>
                  <button
                    type="button"
                    onClick={() => triggerDownload(JSON.stringify(createdInfo.backup, null, 2), createdInfo.filename)}
                    className="text-[#174D3C] font-semibold hover:underline cursor-pointer"
                  >
                    Save File
                  </button>
                </div>
                <p className="text-slate-500">
                  ID: {createdInfo.backupId} • {createdInfo.totalRecords} records • {formatBytes(createdInfo.fileSizeBytes)}
                </p>
              </div>
            )}
          </div>

          {/* Upload & Validate */}
          <div className="p-4 rounded-xl border border-slate-200/90 bg-slate-50/50 space-y-3">
            <div>
              <h3 className="text-xs font-bold uppercase tracking-wider text-slate-700 flex items-center gap-1.5">
                <Upload className="w-4 h-4 text-[#174D3C]" />
                Upload &amp; Validate Backup
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload a `.json` backup (max {formatBytes(overview?.maxUploadBytes ?? 25 * 1024 * 1024)}) to preview
                metadata, checksum, and impact before restoring.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <input
                ref={fileInputRef}
                type="file"
                accept="application/json,.json"
                onChange={handleFileUpload}
                className="hidden"
                aria-label="Upload JSON backup file"
              />
              <button
                type="button"
                disabled={busyAction !== null}
                onClick={() => fileInputRef.current?.click()}
                className="px-3.5 py-2 bg-slate-900 hover:bg-slate-800 disabled:opacity-60 text-white text-xs font-semibold rounded-lg transition-colors flex items-center gap-1.5 cursor-pointer"
              >
                <Upload className="w-3.5 h-3.5" />
                <span>{busyAction === "validate" ? "Validating..." : "Upload Backup"}</span>
              </button>
              {uploadedFilename && <span className="text-xs text-slate-600 truncate max-w-xs">{uploadedFilename}</span>}
            </div>
          </div>
        </div>

        {/* Status / Error Alerts */}
        {statusMessage && (
          <div
            role="status"
            className="p-3.5 rounded-xl bg-[#EAF3EE] border border-[#16805D]/25 flex items-start gap-2.5"
          >
            <CheckCircle2 className="w-4 h-4 text-[#16805D] mt-0.5 shrink-0" />
            <p className="text-xs text-[#174D3C] font-medium">{statusMessage}</p>
          </div>
        )}

        {error && (
          <div role="alert" className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 flex items-start gap-2.5">
            <XCircle className="w-4 h-4 text-[#DC3545] mt-0.5 shrink-0" />
            <p className="text-xs text-rose-900 font-medium">{error}</p>
          </div>
        )}

        {/* Validation Preview & Restoration Mode Selection */}
        {validation && (
          <div className="p-4 rounded-xl border border-slate-200 bg-white space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 pb-3">
              <div className="flex items-center gap-2">
                {validation.valid ? (
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#EAF3EE] text-[#16805D]">
                    VALIDATED
                  </span>
                ) : (
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-rose-100 text-[#DC3545]">
                    VALIDATION FAILED
                  </span>
                )}
                <span className="text-xs font-semibold text-slate-800">
                  {validation.metadata?.backupId || "Invalid Backup"}
                </span>
              </div>
              {validation.metadata && (
                <span className="text-xs text-slate-500">
                  Checksum:{" "}
                  <strong className={validation.metadata.checksumVerified ? "text-[#16805D]" : "text-[#DC3545]"}>
                    {validation.metadata.checksumVerified ? "SHA-256 Verified" : "Mismatch"}
                  </strong>
                </span>
              )}
            </div>

            {validation.errors.length > 0 && (
              <ul className="text-xs text-rose-800 bg-rose-50/70 border border-rose-200 rounded-lg p-3 space-y-1 list-disc list-inside">
                {validation.errors.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}

            {validation.warnings.length > 0 && (
              <ul className="text-xs text-amber-900 bg-amber-50/70 border border-amber-200 rounded-lg p-3 space-y-1 list-disc list-inside">
                {validation.warnings.map((item, idx) => (
                  <li key={idx}>{item}</li>
                ))}
              </ul>
            )}

            {validation.metadata && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 text-xs">
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 block">Estate / App</span>
                  <span className="font-semibold text-slate-900">{validation.metadata.estateId}</span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 block">Format / Schema</span>
                  <span className="font-semibold text-slate-900">
                    v{validation.metadata.backupFormatVersion} / {validation.metadata.schemaVersion}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 block">Created At</span>
                  <span className="font-semibold text-slate-900">
                    {new Date(validation.metadata.createdAt).toLocaleString()}
                  </span>
                </div>
                <div className="p-2.5 rounded-lg bg-slate-50 border border-slate-100">
                  <span className="text-slate-500 block">Total Records</span>
                  <span className="font-semibold text-slate-900">{validation.metadata.totalRecords}</span>
                </div>
              </div>
            )}

            {nonZeroCounts.length > 0 && (
              <div className="flex flex-wrap gap-1.5">
                {nonZeroCounts.map(([key, count]) => (
                  <span
                    key={key}
                    className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-medium"
                  >
                    {key}: {count}
                  </span>
                ))}
              </div>
            )}

            {validation.valid && validation.impactByMode && (
              <div className="space-y-3 pt-2 border-t border-slate-100">
                <label className="block text-xs font-bold uppercase tracking-wider text-slate-700">
                  Select Restoration Mode
                </label>
                <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                  {(
                    [
                      {
                        id: "merge",
                        title: "Merge Data",
                        desc: "Insert missing records without overwriting existing records.",
                      },
                      {
                        id: "update_merge",
                        title: "Update & Merge",
                        desc: "Update matching records and insert missing records; keep unrelated data.",
                      },
                      {
                        id: "full",
                        title: "Full Restore",
                        desc: "Replace all business data with backup (preserves admin/user logins).",
                      },
                    ] as const
                  ).map((opt) => (
                    <button
                      key={opt.id}
                      type="button"
                      onClick={() => setSelectedMode(opt.id)}
                      className={`text-left p-3 rounded-xl border transition-colors cursor-pointer ${
                        selectedMode === opt.id
                          ? opt.id === "full"
                            ? "border-[#DC3545] bg-rose-50/50"
                            : "border-[#174D3C] bg-[#EAF3EE]/60"
                          : "border-slate-200 hover:bg-slate-50"
                      }`}
                    >
                      <div className="text-xs font-bold text-slate-900">{opt.title}</div>
                      <p className="text-[11px] text-slate-600 mt-0.5">{opt.desc}</p>
                    </button>
                  ))}
                </div>

                {selectedImpact && (
                  <div className="p-3 rounded-lg bg-slate-50 border border-slate-200 flex flex-wrap items-center justify-between gap-3 text-xs">
                    <div className="flex flex-wrap gap-4">
                      <span>
                        Insert: <strong>{selectedImpact.toInsert}</strong>
                      </span>
                      <span>
                        Update: <strong>{selectedImpact.toUpdate}</strong>
                      </span>
                      <span>
                        Skip: <strong>{selectedImpact.toSkip}</strong>
                      </span>
                      <span>
                        Remove: <strong className={selectedImpact.toRemove > 0 ? "text-[#DC3545]" : ""}>{selectedImpact.toRemove}</strong>
                      </span>
                      <span>
                        Total After: <strong>{selectedImpact.totalAfter}</strong>
                      </span>
                    </div>

                    <button
                      type="button"
                      disabled={busyAction !== null}
                      onClick={() => setShowConfirmModal(true)}
                      className={`px-4 py-2 text-white text-xs font-semibold rounded-lg transition-colors cursor-pointer ${
                        selectedMode === "full"
                          ? "bg-[#DC3545] hover:bg-[#b91c1c]"
                          : "bg-[#174D3C] hover:bg-[#123d30]"
                      }`}
                    >
                      Review &amp; Restore
                    </button>
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Restoration Result Summary */}
        {restoreSummary && (
          <div className="p-4 rounded-xl bg-[#EAF3EE] border border-[#16805D]/30 space-y-2 text-xs">
            <h4 className="font-bold text-[#174D3C] uppercase tracking-wider">Restoration Summary</h4>
            <div className="grid grid-cols-2 sm:grid-cols-5 gap-2 text-slate-800">
              <span>Inserted: <strong>{restoreSummary.inserted}</strong></span>
              <span>Updated: <strong>{restoreSummary.updated}</strong></span>
              <span>Skipped: <strong>{restoreSummary.skipped}</strong></span>
              <span>Removed: <strong>{restoreSummary.removed}</strong></span>
              <span>Total Records: <strong>{restoreSummary.totalRecordsAfter}</strong></span>
            </div>
            <p className="text-[11px] text-slate-600">
              Pre-restoration recovery snapshot saved: <strong>{restoreSummary.recoverySnapshotSaved ? "Yes" : "No"}</strong>{" "}
              • User accounts preserved: <strong>{restoreSummary.preservedUserAccounts}</strong>
            </p>
          </div>
        )}

        {/* Backup & Restoration History */}
        <div className="space-y-2">
          <h3 className="text-xs font-bold uppercase tracking-wider text-slate-600 flex items-center gap-1.5">
            <History className="w-3.5 h-3.5 text-[#174D3C]" />
            Backup &amp; Restoration Audit History
          </h3>
          <div className="overflow-x-auto rounded-xl border border-slate-200">
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                <tr>
                  <th className="px-3 py-2">Date / Time</th>
                  <th className="px-3 py-2">Operation</th>
                  <th className="px-3 py-2">Admin</th>
                  <th className="px-3 py-2">Records</th>
                  <th className="px-3 py-2">Size</th>
                  <th className="px-3 py-2">Status</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {overview?.history?.length ? (
                  overview.history.map((entry) => (
                    <tr key={entry.id} className="hover:bg-slate-50/60">
                      <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                        {new Date(entry.performedAt).toLocaleString()}
                      </td>
                      <td className="px-3 py-2 font-medium text-slate-800">{entry.operationType}</td>
                      <td className="px-3 py-2 text-slate-700">{entry.performedBy}</td>
                      <td className="px-3 py-2 text-slate-700">{entry.totalRecords}</td>
                      <td className="px-3 py-2 text-slate-600">{formatBytes(entry.fileSizeBytes)}</td>
                      <td className="px-3 py-2">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            entry.status === "SUCCESS"
                              ? "bg-[#EAF3EE] text-[#16805D]"
                              : "bg-rose-100 text-[#DC3545]"
                          }`}
                        >
                          {entry.status}
                        </span>
                      </td>
                    </tr>
                  ))
                ) : (
                  <tr>
                    <td colSpan={6} className="px-3 py-4 text-center text-slate-400">
                      No backup or restoration operations recorded yet.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Explicit Confirmation Modal */}
      {showConfirmModal && (
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby="restore-modal-title"
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-4"
        >
          <div className="bg-white rounded-2xl max-w-md w-full border border-slate-200 shadow-xl p-6 space-y-4">
            <div className="flex items-start gap-3">
              <div
                className={`w-10 h-10 rounded-full flex items-center justify-center shrink-0 ${
                  selectedMode === "full" ? "bg-rose-50" : "bg-[#EAF3EE]"
                }`}
              >
                {selectedMode === "full" ? (
                  <ShieldAlert className="w-5 h-5 text-[#DC3545]" />
                ) : (
                  <AlertTriangle className="w-5 h-5 text-[#174D3C]" />
                )}
              </div>
              <div>
                <h3 id="restore-modal-title" className="text-base font-bold text-slate-900">
                  Confirm {selectedMode === "full" ? "Full Restore" : selectedMode === "update_merge" ? "Update & Merge" : "Merge Data"}
                </h3>
                <p className="text-xs text-slate-600 mt-1">
                  A recovery snapshot will be saved automatically before modifying PostgreSQL records. Administrator
                  logins are always preserved.
                </p>
              </div>
            </div>

            {selectedMode === "full" && (
              <div className="space-y-3 pt-1">
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Administrator Password (Re-authentication)
                  </label>
                  <input
                    type="password"
                    value={adminPassword}
                    onChange={(e) => setAdminPassword(e.target.value)}
                    placeholder="Enter administrator password"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#174D3C]"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Type <span className="font-mono text-[#DC3545]">FULL RESTORE</span> to confirm
                  </label>
                  <input
                    type="text"
                    value={confirmPhrase}
                    onChange={(e) => setConfirmPhrase(e.target.value)}
                    placeholder="FULL RESTORE"
                    className="w-full px-3 py-2 text-xs rounded-lg border border-slate-300 focus:outline-none focus:ring-2 focus:ring-[#DC3545]"
                  />
                </div>
              </div>
            )}

            <div className="flex items-center justify-end gap-2.5 pt-2">
              <button
                type="button"
                disabled={busyAction === "restore"}
                onClick={() => {
                  setShowConfirmModal(false);
                  setAdminPassword("");
                  setConfirmPhrase("");
                }}
                className="px-4 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-100 rounded-lg cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  busyAction === "restore" ||
                  (selectedMode === "full" && (!adminPassword || confirmPhrase !== "FULL RESTORE"))
                }
                onClick={handleExecuteRestore}
                className={`px-4 py-2 text-xs font-semibold text-white rounded-lg disabled:opacity-50 cursor-pointer ${
                  selectedMode === "full"
                    ? "bg-[#DC3545] hover:bg-[#b91c1c]"
                    : "bg-[#174D3C] hover:bg-[#123d30]"
                }`}
              >
                {busyAction === "restore" ? "Restoring..." : "Execute Restoration"}
              </button>
            </div>
          </div>
        </div>
      )}
    </ContentCard>
  );
}
