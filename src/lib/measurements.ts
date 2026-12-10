/** Body measurements for an order (tailoring). Stored as { key: number } in order_measurements.sizes. */
export const MEASUREMENT_FIELDS = [
  { key: "bust", label: "Bust" },
  { key: "under_bust", label: "Under bust" },
  { key: "waist", label: "Waist" },
  { key: "hip", label: "Hip" },
  { key: "shoulder", label: "Shoulder" },
  { key: "neck", label: "Neck" },
  { key: "bust_point", label: "Bust point (nipple to nipple)" },
  { key: "shoulder_to_bust", label: "Shoulder to bust point" },
  { key: "shoulder_to_under_bust", label: "Shoulder to under bust" },
  { key: "shoulder_to_waist", label: "Shoulder to waist" },
  { key: "sleeve_length", label: "Sleeve length" },
  { key: "round_sleeve", label: "Round sleeve (arm)" },
  { key: "armhole", label: "Armhole" },
  { key: "blouse_length", label: "Blouse / top length" },
  { key: "full_length", label: "Full (dress) length" },
  { key: "skirt_length", label: "Skirt length" },
  { key: "trouser_length", label: "Trouser length" },
  { key: "thigh", label: "Thigh" },
  { key: "knee", label: "Knee" },
  { key: "ankle", label: "Ankle / trouser bottom" },
] as const;

export type MeasurementKey = (typeof MEASUREMENT_FIELDS)[number]["key"];
export type MeasurementUnit = "cm" | "in";

const LABEL = new Map<string, string>(MEASUREMENT_FIELDS.map((f) => [f.key, f.label]));
export const measurementLabel = (key: string) => LABEL.get(key) ?? key.replace(/_/g, " ");

/**
 * Turns form text into stored numbers: blanks are dropped, the rest must be numbers between 0 and 1000
 * with up to 2 decimals. Returns the problem field's label on error.
 */
export function parseMeasurements(input: Record<string, string>): { ok: true; sizes: Record<string, number> } | { ok: false; field: string } {
  const sizes: Record<string, number> = {};
  for (const f of MEASUREMENT_FIELDS) {
    const raw = (input[f.key] ?? "").trim().replace(",", ".");
    if (raw === "") continue;
    if (!/^\d{1,3}(\.\d{1,2})?$/.test(raw) || Number(raw) <= 0) return { ok: false, field: f.label };
    sizes[f.key] = Number(raw);
  }
  return { ok: true, sizes };
}

/** "36 in" / "91.5 cm" */
export const formatMeasurement = (n: number, unit: MeasurementUnit) =>
  `${new Intl.NumberFormat("en-NG", { maximumFractionDigits: 2 }).format(n)} ${unit}`;
