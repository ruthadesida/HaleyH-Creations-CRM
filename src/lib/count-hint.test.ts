import { describe, expect, it } from "vitest";
import { countHint, readQty, startingCount, usualUnit } from "./count-hint";

describe("countHint", () => {
  it.each([
    ["20 yards", { qty: "20", unit: "yd" }], ["1 roll", { qty: "1", unit: "roll" }], ["3 packets", { qty: "3", unit: "pack" }],
    ["1  pack", { qty: "1", unit: "pack" }], ["6", { qty: "6", unit: null }], ["2.5 yds", { qty: "2.5", unit: "yd" }],
  ])("reads %s", (text, want) => expect(countHint(text)).toEqual(want));
  it.each([null, "", "Big", "0", "Navy blue", "5 an half yards", "Twenty seven yards", "60 inch"])("leaves %s to the person", (text) =>
    expect(countHint(text)).toBeNull());
});

describe("usualUnit", () => {
  it("counts cloth by the yard and everything else by the piece", () => {
    expect(usualUnit("Fabric")).toBe("yd");
    expect(usualUnit("Zips & fasteners")).toBe("pc");
    expect(usualUnit(null)).toBe("pc");
  });
});

describe("startingCount", () => {
  const dim = (u: string) => (["m", "yd"].includes(u) ? "length" : u);
  const start = (specs: string | null, category = "Fabric", base_unit = "m", can_change_unit = true) =>
    startingCount({ specs, category, base_unit, can_change_unit }, dim);
  it("takes the number together with its unit", () => {
    expect(start("20 yards")).toEqual({ qty: "20", unit: "yd", suggested: true });
    expect(start("20 yards", "Fabric", "m", false)).toEqual({ qty: "20", unit: "yd", suggested: true });
  });
  it("drops the number when its unit can't be used", () => expect(start("4 rolls", "Fabric", "m", false)).toEqual({ qty: "", unit: "m", suggested: false }));
  it("asks for the unit of a bare number, except for things counted by the piece", () => {
    expect(start("4").unit).toBe("");
    expect(start("4", "Zips & fasteners").unit).toBe("pc");
    expect(start("4", "Zips & fasteners", "m", false).unit).toBe("");
    expect(start("4", "Fabric", "roll").unit).toBe("roll");
  });
  it("keeps the item's own unit when there is no note", () => expect(start(null, "Zips & fasteners")).toEqual({ qty: "", unit: "m", suggested: false }));
});

describe("readQty", () => {
  it("tells empty, a number and a mistake apart", () => {
    expect(readQty(" ")).toBeNull();
    expect(readQty("1,200.5")).toBe(1200.5);
    expect(readQty("5 yards")).toBeNaN();
  });
});
