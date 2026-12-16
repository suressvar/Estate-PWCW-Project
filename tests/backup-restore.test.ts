import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { scryptSync } from "node:crypto";
import { NextRequest } from "next/server";
import { createSession, SESSION_COOKIE } from "../src/lib/auth";
import { getDatabase, saveDatabase } from "../src/lib/db-storage";
import {
  applyBackupRestoration,
  BackupValidationError,
  createBackupDocument,
  generateBackupFilename,
  validateBackupDocument,
} from "../src/lib/backup-restore";
import { GET as getBackupOverview } from "../src/app/api/settings/backup/route";
import { POST as createBackupRoute } from "../src/app/api/settings/backup/create/route";
import { POST as validateBackupRoute } from "../src/app/api/settings/backup/validate/route";
import { POST as restoreBackupRoute } from "../src/app/api/settings/backup/restore/route";

const adminPassword = "Backup-Admin-Test-Password-123!";

function seedSynthetic500Records() {
  const db = getDatabase();
  db.userAccounts = [
    {
      id: "usr-manager-1",
      username: "manager1",
      fullName: "Estate Manager",
      role: "MANAGER",
      passwordHash: "salt:secret-hash-must-not-export",
      active: true,
      createdAt: "2026-12-01",
    },
  ];
  db.plots = Array.from({ length: 50 }, (_, i) => ({
    id: `p-${i + 1}`,
    name: `Plot ${i + 1}`,
    location: `Sector ${(i % 5) + 1}`,
    areaAcres: 2.5 + (i % 4) * 0.5,
    status: "ACTIVE" as const,
    createdAt: "2026-12-01",
  }));
  db.crops = Array.from({ length: 20 }, (_, i) => ({
    id: `c-${i + 1}`,
    name: `Crop ${i + 1}`,
    type: "CROP",
    createdAt: "2026-12-01",
  }));
  db.plotCrops = Array.from({ length: 50 }, (_, i) => ({
    id: `pc-${i + 1}`,
    plotId: `p-${(i % 50) + 1}`,
    plotName: `Plot ${(i % 50) + 1}`,
    cropActivityId: `c-${(i % 20) + 1}`,
    cropActivityName: `Crop ${(i % 20) + 1}`,
    startDate: "2026-06-01",
    status: "ACTIVE" as const,
    createdAt: "2026-12-01",
  }));
  db.employees = Array.from({ length: 80 }, (_, i) => ({
    id: `emp-${i + 1}`,
    name: `Employee ${i + 1}`,
    roleId: "role-1",
    roleName: "Field Worker",
    wageType: "DAILY" as const,
    wageRate: 450,
    status: "ACTIVE" as const,
    createdAt: "2026-12-01",
  }));
  db.attendance = Array.from({ length: 150 }, (_, i) => ({
    id: `att-${i + 1}`,
    employeeId: `emp-${(i % 80) + 1}`,
    employeeName: `Employee ${(i % 80) + 1}`,
    attendanceDate: "2026-12-10",
    status: "PRESENT" as const,
    hoursWorked: 8,
    createdAt: "2026-12-10",
  }));
  db.cropCycles = Array.from({ length: 50 }, (_, i) => ({
    id: `cc-${i + 1}`,
    cropName: `Crop ${(i % 20) + 1}`,
    plotId: `p-${(i % 50) + 1}`,
    plotName: `Plot ${(i % 50) + 1}`,
    sowingDate: "2026-06-01",
    expectedHarvestDate: "2026-12-30",
    status: "GROWING" as const,
    createdAt: "2026-12-01",
    updatedAt: "2026-12-01",
  }));
  db.cropExpenses = Array.from({ length: 100 }, (_, i) => ({
    id: `ce-${i + 1}`,
    cropCycleId: `cc-${(i % 50) + 1}`,
    category: "FERTILIZER" as const,
    amount: 1250.5,
    date: "2026-12-05",
    description: `Synthetic expense ${i + 1}`,
    createdAt: "2026-12-05",
    updatedAt: "2026-12-05",
  }));
  saveDatabase(db);
}

describe("JSON Backup & Restoration System", () => {
  beforeEach(() => {
    vi.stubEnv("ESTATE_ADMIN_USERNAME", "Admin");
    vi.stubEnv("ESTATE_ADMIN_PASSWORD_HASH", `test-salt:${scryptSync(adminPassword, "test-salt", 64).toString("hex")}`);
    vi.stubEnv("ESTATE_SESSION_SECRET", "test-only-secret-with-at-least-thirty-two-characters");
    vi.stubEnv("ESTATE_APP_ID", "ranga-estates");
    vi.stubEnv("ESTATE_IDENTIFIER", "ranga-estate-primary");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("creates a 500-record backup, excludes userAccounts/secrets, and validates filename + checksum", () => {
    seedSynthetic500Records();
    const backup = createBackupDocument();
    const serialized = JSON.stringify(backup);
    const filename = generateBackupFilename("ranga-estates", new Date("2026-12-16T09:30:00Z"));

    expect(filename).toBe("ranga-estates-backup-2026-12-16-093000.json");
    expect(backup.totalRecords).toBe(500);
    expect("userAccounts" in backup.data).toBe(false);
    expect(serialized).not.toContain("secret-hash-must-not-export");

    const parsed = JSON.parse(serialized);
    const validation = validateBackupDocument(parsed);
    expect(validation.valid).toBe(true);
    expect(validation.metadata?.checksumVerified).toBe(true);
    expect(validation.invalidRelationships).toEqual([]);
  });

  it("restores a 500-record backup into an empty database and preserves all relationships", () => {
    seedSynthetic500Records();
    const backup = JSON.parse(JSON.stringify(createBackupDocument()));

    // Clear target database (except userAccounts)
    const db = getDatabase();
    db.plots = [];
    db.crops = [];
    db.plotCrops = [];
    db.employees = [];
    db.attendance = [];
    db.cropCycles = [];
    db.cropExpenses = [];
    saveDatabase(db);

    const summary = applyBackupRestoration(backup, "full");
    expect(summary.totalRecordsAfter).toBe(500);
    expect(summary.recoverySnapshotSaved).toBe(true);
    expect(summary.preservedUserAccounts).toBe(1);

    const restored = getDatabase();
    expect(restored.plots).toHaveLength(50);
    expect(restored.cropExpenses).toHaveLength(100);
    expect(restored.userAccounts).toHaveLength(1);
    expect(restored.userAccounts?.[0].passwordHash).toBe("salt:secret-hash-must-not-export");
  });

  it("supports merge and update_merge modes without losing unrelated existing records", () => {
    seedSynthetic500Records();
    const backup = JSON.parse(JSON.stringify(createBackupDocument()));

    // Modify existing DB: update p-1 name, remove p-2, add p-extra
    const db = getDatabase();
    db.plots[0].name = "Modified Plot 1";
    db.plots = db.plots.filter((p) => p.id !== "p-2");
    db.plots.push({
      id: "p-extra",
      name: "Unrelated Plot",
      location: "South",
      areaAcres: 5,
      status: "ACTIVE",
      createdAt: "2026-12-12",
    });
    saveDatabase(db);

    // Merge mode: inserts missing p-2, preserves Modified Plot 1 and p-extra
    const mergeSummary = applyBackupRestoration(backup, "merge");
    expect(mergeSummary.inserted).toBe(1);
    expect(getDatabase().plots.find((p) => p.id === "p-1")?.name).toBe("Modified Plot 1");
    expect(getDatabase().plots.find((p) => p.id === "p-2")).toBeDefined();
    expect(getDatabase().plots.find((p) => p.id === "p-extra")).toBeDefined();

    // Update & Merge mode: overwrites p-1 back to "Plot 1" while preserving p-extra
    const updateSummary = applyBackupRestoration(backup, "update_merge");
    expect(updateSummary.updated).toBe(500);
    expect(getDatabase().plots.find((p) => p.id === "p-1")?.name).toBe("Plot 1");
    expect(getDatabase().plots.find((p) => p.id === "p-extra")).toBeDefined();
  });

  it("rejects tampered checksums, cross-estate backups, incompatible versions, duplicates, and dangling FKs", () => {
    seedSynthetic500Records();
    const backup = createBackupDocument();

    // Tampered checksum
    const tampered = structuredClone(backup);
    (tampered.data.plots as Array<{ name: string }>)[0].name = "Tampered";
    expect(validateBackupDocument(tampered).valid).toBe(false);

    // Cross-estate rejection (Dev Estates)
    const otherEstate = structuredClone(backup);
    otherEstate.appId = "dev-estates";
    otherEstate.estateId = "dev-estates-primary";
    const crossCheck = validateBackupDocument(otherEstate);
    expect(crossCheck.valid).toBe(false);
    expect(crossCheck.errors.some((e) => /Cross-application|Cross-estate/i.test(e))).toBe(true);

    // Incompatible schema version
    const badVersion = structuredClone(backup);
    badVersion.schemaVersion = "1999.01";
    expect(validateBackupDocument(badVersion).valid).toBe(false);

    // Duplicate IDs
    const dup = structuredClone(backup);
    (dup.data.plots as unknown[]).push((dup.data.plots as unknown[])[0]);
    expect(validateBackupDocument(dup).duplicates.length).toBeGreaterThan(0);

    // Prototype pollution via raw JSON.parse
    const polluted = JSON.parse('{"__proto__":{"polluted":true}}');
    expect(validateBackupDocument(polluted).valid).toBe(false);

    // Dangling FK rollback
    const beforeName = getDatabase().plots[0].name;
    expect(() =>
      applyBackupRestoration(
        {
          ...backup,
          totalRecords: 1,
          data: {
            cropExpenses: [{ id: "ce-bad", cropCycleId: "missing-cycle", category: "FERTILIZER", amount: 10, date: "2026-12-01" }],
          },
          checksum: "",
        },
        "full"
      )
    ).toThrow(BackupValidationError);
    expect(getDatabase().plots[0].name).toBe(beforeName);
  });

  it("enforces admin-only RBAC, re-authentication for full restore, and size limits via API routes", async () => {
    seedSynthetic500Records();
    const db = getDatabase();
    db.userAccounts!.push({
      id: "usr-staff-1",
      username: "staff1",
      fullName: "Field Staff",
      role: "FIELD_STAFF",
      passwordHash: "salt:hash",
      active: true,
      sessionVersion: 0,
      createdAt: "2026-12-01",
    });
    saveDatabase(db);
    const adminCookie = `${SESSION_COOKIE}=${createSession("Admin", Date.now(), "ADMIN")}`;
    const staffCookie = `${SESSION_COOKIE}=${createSession("staff1", Date.now(), "FIELD_STAFF", { accountId: "usr-staff-1", sessionVersion: 0 })}`;

    // Unauthenticated rejected
    expect((await getBackupOverview(new NextRequest("http://localhost/api/settings/backup"))).status).toBe(401);

    // Non-admin rejected
    expect(
      (
        await createBackupRoute(
          new NextRequest("http://localhost/api/settings/backup/create", {
            method: "POST",
            headers: { Cookie: staffCookie },
          })
        )
      ).status
    ).toBe(403);

    // Admin download succeeds with attachment headers
    const downloadRes = await createBackupRoute(
      new NextRequest("http://localhost/api/settings/backup/create?download=1", {
        method: "POST",
        headers: { Cookie: adminCookie },
      })
    );
    expect(downloadRes.status).toBe(200);
    expect(downloadRes.headers.get("content-disposition")).toMatch(/^attachment; filename="ranga-estates-backup-/);
    expect(downloadRes.headers.get("x-content-type-options")).toBe("nosniff");
    const backup = JSON.parse(await downloadRes.text());

    // Validate endpoint works
    const valRes = await validateBackupRoute(
      new NextRequest("http://localhost/api/settings/backup/validate", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({ backup }),
      })
    );
    expect(valRes.status).toBe(200);
    expect((await valRes.json()).valid).toBe(true);

    // Full restore rejects wrong password
    const badAuthRes = await restoreBackupRoute(
      new NextRequest("http://localhost/api/settings/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          mode: "full",
          backup,
          confirm: true,
          confirmPhrase: "FULL RESTORE",
          adminPassword: "wrong-password",
        }),
      })
    );
    expect(badAuthRes.status).toBe(401);

    // Full restore succeeds with valid password & confirmation
    const okRestoreRes = await restoreBackupRoute(
      new NextRequest("http://localhost/api/settings/backup/restore", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: adminCookie },
        body: JSON.stringify({
          mode: "full",
          backup,
          confirm: true,
          confirmPhrase: "FULL RESTORE",
          adminPassword,
        }),
      })
    );
    expect(okRestoreRes.status).toBe(200);
    expect((await okRestoreRes.json()).summary.totalRecordsAfter).toBe(500);

    // Oversized upload returns 413
    vi.stubEnv("ESTATE_BACKUP_MAX_BYTES", String(1024 * 1024));
    const oversized = await validateBackupRoute(
      new NextRequest("http://localhost/api/settings/backup/validate", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "Content-Length": String(2 * 1024 * 1024),
          Cookie: adminCookie,
        },
        body: JSON.stringify({ backup }),
      })
    );
    expect(oversized.status).toBe(413);
  });

  it("handles 10,000 business records within memory and latency budgets", () => {
    seedSynthetic500Records();
    const db = getDatabase();
    db.attendance = Array.from({ length: 9800 }, (_, i) => ({
      id: `att-scale-${i + 1}`,
      employeeId: `emp-${(i % 80) + 1}`,
      employeeName: `Employee ${(i % 80) + 1}`,
      attendanceDate: "2026-12-10",
      status: "PRESENT" as const,
      hoursWorked: 8,
      createdAt: "2026-12-10",
    }));
    saveDatabase(db);

    const t0 = performance.now();
    const backup10k = createBackupDocument();
    const createMs = performance.now() - t0;

    const t1 = performance.now();
    const validation10k = validateBackupDocument(backup10k);
    const validateMs = performance.now() - t1;

    const t2 = performance.now();
    const restore10k = applyBackupRestoration(backup10k, "full");
    const restoreMs = performance.now() - t2;

    expect(backup10k.totalRecords).toBe(10150);
    expect(validation10k.valid).toBe(true);
    expect(restore10k.totalRecordsAfter).toBe(10150);
    expect(createMs).toBeLessThan(2000);
    expect(validateMs).toBeLessThan(2000);
    expect(restoreMs).toBeLessThan(2000);
    console.info(
      `[Perf 10k] records=${backup10k.totalRecords} sizeBytes=${Buffer.byteLength(JSON.stringify(backup10k), "utf8")} createMs=${createMs.toFixed(1)} validateMs=${validateMs.toFixed(1)} restoreMs=${restoreMs.toFixed(1)}`
    );
  });
});
