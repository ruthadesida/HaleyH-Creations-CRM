/**
 * Material categories for a fashion business (clothing, shoes, bags). The database gives each one a code
 * prefix (app.material_category_prefix): keep the two lists the same.
 */
export const MATERIAL_CATEGORIES = [
  { name: "Fabric", prefix: "FAB", hint: "Ankara, lace, aso-oke, adire, silk, chiffon, crepe" },
  { name: "Linings & interfacing", prefix: "LIN", hint: "Lining fabric, interfacing, underlay, net" },
  { name: "Zips & fasteners", prefix: "ZIP", hint: "Zips, buttons, hooks and eyes, press studs, Velcro" },
  { name: "Threads", prefix: "THR", hint: "Sewing and embroidery thread" },
  { name: "Trims & embellishments", prefix: "TRM", hint: "Lace trim, beads, stones, sequins, appliqué" },
  { name: "Elastic, tapes & cords", prefix: "ELA", hint: "Elastic, bias tape, piping, drawcords" },
  { name: "Padding & foam", prefix: "PAD", hint: "Bra cups, wadding, foam" },
  { name: "Leather & shoe materials", prefix: "SHO", hint: "Leather, soles, heels, insoles, shoe glue" },
  { name: "Bag hardware", prefix: "BAG", hint: "Handles, buckles, chains, rings, clasps" },
] as const;

export const PACKAGING_CATEGORIES = [
  { name: "Bags & boxes", prefix: "PKG", hint: "Shopping bags, garment bags, shoe boxes" },
  { name: "Labels & tags", prefix: "LBL", hint: "Brand labels, size labels, swing tags" },
  { name: "Wrapping & fillers", prefix: "WRP", hint: "Tissue, stickers, ribbon, fillers" },
] as const;

export const ALL_MATERIAL_CATEGORIES = [...MATERIAL_CATEGORIES, ...PACKAGING_CATEGORIES];
export const MATERIAL_CATEGORY_NAMES: string[] = ALL_MATERIAL_CATEGORIES.map((c) => c.name);

export const categoriesFor = (kind: string) => (kind === "packaging" ? PACKAGING_CATEGORIES : MATERIAL_CATEGORIES);

export const categoryPrefix = (name: string | null | undefined) =>
  ALL_MATERIAL_CATEGORIES.find((c) => c.name.toLowerCase() === (name ?? "").trim().toLowerCase())?.prefix ?? "MAT";
