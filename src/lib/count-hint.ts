/**
 * Before materials could be counted in rolls and packs, staff typed how many they had into Specifications
 * ("20 yards", "4 rolls", "6"). This reads that back as a suggestion for the count; a person checks every one.
 */
const WORDS: Record<string, string> = {
  yard: "yd", yards: "yd", yd: "yd", yds: "yd", metre: "m", metres: "m", meter: "m", meters: "m", m: "m",
  roll: "roll", rolls: "roll", pack: "pack", packs: "pack", packet: "pack", packets: "pack", cone: "cone", cones: "cone",
  piece: "pc", pieces: "pc", pc: "pc", pcs: "pc", dozen: "dozen", dozens: "dozen", pair: "pair", pairs: "pair",
};

/** Whole text must be a number with an optional unit word; anything else ("Big", "5 an half yards") is left to the person. */
export function countHint(text: string | null | undefined): { qty: string; unit: string | null } | null {
  const m = /^(\d{1,6}(?:\.\d{1,2})?)\s*([a-z]+)?\.?$/i.exec((text ?? "").trim());
  if (!m || Number(m[1]) <= 0) return null;
  if (!m[2]) return { qty: m[1], unit: null };
  const unit = WORDS[m[2].toLowerCase()];
  return unit ? { qty: m[1], unit } : null;
}

const BY_THE_YARD = new Set(["Fabric", "Linings & interfacing", "Trims & embellishments", "Elastic, tapes & cords"]);

/** The unit a category is usually counted in. */
export const usualUnit = (category: string | null | undefined) => (category && BY_THE_YARD.has(category) ? "yd" : "pc");
