import { estateSql, jsonbSql } from "./storage/postgres.ts";


import type { EstateDatabase } from "@/types/storage";
import { DEFAULT_PURCHASE_CATEGORIES } from "../types/estate.ts";
import { DEFAULT_CROP_CATEGORIES, DEFAULT_GROUP_TYPES, DEFAULT_SALES_CATEGORIES, DEFAULT_UNITS, emptyDatabaseState } from "./storage/defaults.ts";

// Preserve existing imports while keeping contracts and seed data out of the storage engine.
export type {
  BaseLog, CropItem, DieselLogItem, FertilizerLogItem,
  MachineryLogItem, PartyItem, PartyType, PlotCropAssociation,
  PlotItem, ProductionLogItem, VoucherLineItem,
} from "@/types/estate";
export type {
  ActivityType, AttendanceRecord, AttendanceStatus, CropCycleItem, CropCycleStatus, CropExpenseCategory, CropExpenseItem,
  CropIncomeItem, CropIncomeSource, DailyLogItem, DailyLogStatus,
  EmployeeItem, EmployeeRoleItem, EmployeeStatus, EstateDatabase,
  ExpenseCategory, ExpenseLedgerItem, ExpenseUnit,
  FeedPurchase, GeneralExpenseItem, GeneralPurchaseLogItem, GodownItem,
  GodownStockMovement, GroupType, InventoryType, LaborLogItem,
  LeaveRecord, LeaveStatus, LeaveType, LedgerGroupItem,
  MachineItem, MachineType, MachineUsageLogItem, ManualStockValuationItem,
  MedicinePurchase, OperationItem, OtherSaleItem, OtherVoucher,
  PettyCashLedgerItem, PnLSide, PurchaseVoucherItem, SalesLogItem,
  StockInventoryItem, UserAccountItem, UserAccountRole, VaccinePurchase, WageEntryItem, WagePaidStatus,
  WageRecord, WageStatus, WageType, WorkActivityItem,
  WorkerActivityLogItem, WorkerAttendanceItem, WorkerAttendanceStatus, WorkerItem,
} from "@/types/storage";
export { DEFAULT_PURCHASE_CATEGORIES } from "../types/estate.ts";
export { DEFAULT_CROP_CATEGORIES, DEFAULT_GROUP_TYPES, DEFAULT_SALES_CATEGORIES, DEFAULT_SEED_PARTIES, DEFAULT_UNITS } from "./storage/defaults.ts";


type Snapshot = { revision: string; payload: EstateDatabase };
type Transaction = { state: Snapshot; pending?: EstateDatabase; aborted: boolean; reset: boolean };
const snapshots = new WeakMap<EstateDatabase, Snapshot>();
let transaction: Transaction | undefined;

function readSnapshot(): Snapshot {
  const row = estateSql(`
    SELECT json_build_object('revision', revision::text, 'payload', payload)
    FROM public.estate_state WHERE singleton;
  `);
  if (!row) throw new Error("Estate database is empty. Run the PostgreSQL import before starting the app.");
  const state = JSON.parse(row) as Snapshot;
  if (!/^\d+$/u.test(state.revision)) throw new Error("Invalid estate database revision.");

  const stored = state.payload;
  if (!stored || typeof stored !== "object" || Array.isArray(stored)) {
    throw new Error("Invalid estate database payload.");
  }
  for (const key of Object.keys(emptyDatabaseState) as (keyof EstateDatabase)[]) {
    if (key in stored && !Array.isArray(stored[key])) throw new Error(`Invalid estate collection: ${key}`);
  }
  const data = { ...structuredClone(emptyDatabaseState), ...stored };
  if (!stored.cropCategories?.length) {
    data.cropCategories = [...new Set([...DEFAULT_CROP_CATEGORIES, ...data.crops.map(crop => crop.type).filter(Boolean)])];
  }
  if (!stored.groupTypes?.length) {
    data.groupTypes = [...new Set([...DEFAULT_GROUP_TYPES, ...data.ledgerGroups.map(group => group.groupType).filter(Boolean)])];
  }
  if (!stored.purchaseCategories?.length) {
    data.purchaseCategories = [...new Set([...DEFAULT_PURCHASE_CATEGORIES, ...data.generalPurchaseLogs.map(voucher => voucher.category).filter(Boolean)])];
  }
  if (!stored.salesCategories?.length) data.salesCategories = [...DEFAULT_SALES_CATEGORIES];
  if (!stored.expenseUnits?.length) data.expenseUnits = structuredClone(DEFAULT_UNITS);
  return { revision: state.revision, payload: data };
}

function commit(state: Snapshot, data: EstateDatabase, reset = false) {
  const revision = state.revision;
  const result = estateSql(`
    WITH previous AS MATERIALIZED (
      SELECT revision, payload FROM public.estate_state
      WHERE singleton AND revision = ${revision} FOR UPDATE
    ), updated AS (
      UPDATE public.estate_state AS estate
      SET payload = ${jsonbSql(data)}, revision = estate.revision + 1
      FROM previous WHERE estate.singleton AND estate.revision = previous.revision
      RETURNING previous.revision, previous.payload
    ), backup AS (
      INSERT INTO public.estate_reset_history (revision, payload)
      SELECT revision, payload FROM updated WHERE ${reset ? "true" : "false"}
    )
    SELECT count(*) FROM updated;
  `);
  if (result !== "1") throw new Error("Estate records changed in another request. Reload and try again.");
}

export function getDatabase(): EstateDatabase {
  if (transaction) return transaction.pending ?? transaction.state.payload;
  const snapshot = readSnapshot();
  snapshots.set(snapshot.payload, snapshot);
  return snapshot.payload;
}

export function saveDatabase(data: EstateDatabase) {
  if (transaction) {
    transaction.pending = data;
    return;
  }
  const current = snapshots.get(data);
  if (!current) throw new Error("Read estate records before saving changes.");
  snapshots.delete(data);
  commit(current, data);
}

export function withTransaction<T>(work: () => T): T {
  if (work.constructor.name === "AsyncFunction") throw new Error("Storage transactions must be synchronous.");
  if (transaction) {
    try {
      return work();
    } catch (error) {
      transaction.aborted = true;
      throw error;
    }
  }
  const active: Transaction = { state: readSnapshot(), aborted: false, reset: false };
  transaction = active;
  try {
    const result = work();
    if (typeof (result as { then?: unknown } | null)?.then === "function") {
      throw new Error("Storage transactions must be synchronous.");
    }
    if (active.aborted) throw new Error("Transaction aborted after a nested operation failed.");
    if (active.pending) commit(active.state, active.pending, active.reset);
    return result;
  } finally {
    transaction = undefined;
  }
}

export function resetAllData(): EstateDatabase {
  return withTransaction(() => {
    const data = structuredClone(emptyDatabaseState);
    transaction!.reset = true;
    saveDatabase(data);
    return data;
  });
}
