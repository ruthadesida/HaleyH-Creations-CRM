import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { ALL_MATERIAL_CATEGORIES, categoriesFor, categoryPrefix } from "./material-categories";

describe("material categories", () => {
  it("gives each category a unique prefix", () => {
    expect(new Set(ALL_MATERIAL_CATEGORIES.map((c) => c.prefix)).size).toBe(ALL_MATERIAL_CATEGORIES.length);
  });
  it("puts zips with fasteners and lining with interfacing", () => {
    expect(categoryPrefix("Zips & fasteners")).toBe("ZIP");
    expect(categoryPrefix("linings & interfacing")).toBe("LIN");
    expect(categoryPrefix("Something else")).toBe("MAT");
  });
  it("offers packaging categories only for packaging", () => {
    expect(categoriesFor("packaging").map((c) => c.prefix)).toEqual(["PKG", "LBL", "WRP"]);
    expect(categoriesFor("raw_material").some((c) => c.prefix === "PKG")).toBe(false);
  });
  it("matches the prefixes the database uses", () => {
    const sql = readFileSync("supabase/migrations/20261213000052_material_codes_and_prices.sql", "utf8");
    for (const c of ALL_MATERIAL_CATEGORIES) expect(sql).toContain(`when '${c.name.toLowerCase()}' then '${c.prefix}'`);
  });
});
