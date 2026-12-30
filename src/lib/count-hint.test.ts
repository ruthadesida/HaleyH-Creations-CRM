import { describe, expect, it } from "vitest";
import { countHint, usualUnit } from "./count-hint";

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
