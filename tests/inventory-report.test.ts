import { describe, expect, it } from "vitest";
import { getDatabase } from "../src/lib/db-storage";
import { addGodownItem, issueGodownItemToMenu } from "../src/lib/godown-data";
import { getInventoryReport } from "../src/lib/inventory-report-data";
import { createOperationItem } from "../src/lib/operation-items-data";
import { defaultSeedData } from "../src/lib/storage/defaults";
import { requestApi } from "./helpers/api";

describe("Inventory report", () => {
  it("reconciles a purchase voucher and Godown dispatch across months", async () => {
    const purchaseDate = "2026-11-15";
    const purchase = await requestApi("/api/vouchers/feed", "POST", {
      feedName: "Urea", quantity: 10, cost: 200, unit: "kg", purchaseDate,
    });
    expect(purchase.status).toBe(201);
    const voucher = await purchase.json();
    const lot = getDatabase().godownItems?.find((item) => item.sourceVoucherId === voucher.id);
    expect(lot?.availableQuantity).toBe(10);
    const dispatch = await requestApi("/api/godown/issue", "POST", {
      godownItemId: lot?.id, destinationMenu: "Fertilizer", quantity: 3, date: purchaseDate,
    });
    expect(dispatch.status).toBe(200);
    expect(getInventoryReport("2026-11")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Urea", opening: 0, purchased: 10, purchaseValue: 200,
        consumption: 3, consumptionValue: 60, closing: 7, closingValue: 140 }),
    ]));
    expect(getInventoryReport("2026-12")).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: "Urea", opening: 7, openingValue: 140, purchased: 0, consumption: 0, closing: 7 }),
    ]));
  });

  it("shows no rows for empty inventory", () => {
    expect(getInventoryReport()).toEqual([]);
  });

  it("reconciles each stock source without counting a linked Godown item twice", () => {
    const lot = addGodownItem({
      name: "Pipe fittings",
      category: "Irrigation & Piping",
      unit: "pcs",
      location: "Godown",
      receivedDate: "2026-11-20",
      totalReceivedQuantity: 20,
      availableQuantity: 18,
      ratePerUnit: 12.5,
      minStockAlert: 5,
    });
    issueGodownItemToMenu({
      godownItemId: lot.id,
      destinationMenu: "General Purchases / Plot Ops",
      quantity: 3,
      date: "2026-11-21",
    });

    const tools = {
      category: "Tools & Hardware",
      unit: "pcs",
      status: "ACTIVE" as const,
      currentStock: 4,
      defaultRate: 25,
    };
    createOperationItem({ ...tools, itemCode: "TOOL-001", name: "Hand tools" });
    createOperationItem({ ...tools, itemCode: "TOOL-002", name: "Linked fittings", sourceGodownItemId: lot.id });

    const db = getDatabase();
    db.feedInventory = [defaultSeedData.feedInventory[0]];
    db.medicineInventory = [defaultSeedData.medicineInventory[0]];
    db.vaccineInventory = [defaultSeedData.vaccineInventory[0]];

    const report = getInventoryReport("2026-11");
    expect(report).toHaveLength(5);
    expect(report).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: "Godown", opening: 0, purchased: 20, purchaseValue: 250, consumption: 5, closing: 15, closingValue: 187.5 }),
      expect.objectContaining({ source: "Operation Items", opening: 4, openingValue: 100, consumption: 0, closing: 4 }),
      expect.objectContaining({ source: "Feed", opening: 33, openingValue: 14850, consumption: 0, closing: 33 }),
      expect.objectContaining({ source: "Medicine", opening: 0, consumption: 0, closing: 0 }),
      expect.objectContaining({ source: "Vaccines", opening: 2, consumption: 0, closing: 2 }),
    ]));
  });
  it("carries value forward and updates the average only as purchases arrive", () => {
    const stock = { name: "Pipe fittings", category: "Irrigation", unit: "pcs", location: "Godown",
      totalReceivedQuantity: 10, availableQuantity: 10, minStockAlert: 1 };
    const oldLot = addGodownItem({ ...stock, receivedDate: "2026-09-20", ratePerUnit: 10 });
    const issue = (date: string) => issueGodownItemToMenu({
      godownItemId: oldLot.id, destinationMenu: "General Purchases / Plot Ops", quantity: 2, date,
    });
    issue("2026-10-02");
    addGodownItem({ ...stock, receivedDate: "2026-10-03", ratePerUnit: 28 });
    issue("2026-10-04");
    const [september] = getInventoryReport("2026-09");
    const [october] = getInventoryReport("2026-10");
    const [november] = getInventoryReport("2026-11");
    expect(october).toMatchObject({ opening: september.closing, openingValue: september.closingValue,
      purchased: 10, purchaseValue: 280, consumption: 4, consumptionValue: 60, consumptionDifference: 20,
      closing: 16, closingValue: 320, averageRate: 20 });
    expect(october.issues).toMatchObject([
      { averageRate: 10, value: 20, difference: 0 },
      { averageRate: 20, value: 40, difference: 20 },
    ]);
    expect(november).toMatchObject({ opening: 16, openingValue: 320, purchased: 0, consumption: 0, closing: 16, closingValue: 320 });
  });
});
