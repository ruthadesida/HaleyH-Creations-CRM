import { describe, expect, it } from "vitest";
import { formatMeasurement, measurementLabel, parseMeasurements } from "./measurements";

describe("parseMeasurements", () => {
  it("keeps filled numbers and drops blanks", () => {
    expect(parseMeasurements({ bust: "36", waist: " 30.5 ", hip: "" })).toEqual({ ok: true, sizes: { bust: 36, waist: 30.5 } });
  });
  it("accepts a comma as the decimal mark", () => {
    expect(parseMeasurements({ bust: "91,5" })).toEqual({ ok: true, sizes: { bust: 91.5 } });
  });
  it("rejects words, zero, negatives and silly sizes, naming the field", () => {
    expect(parseMeasurements({ bust: "thirty" })).toEqual({ ok: false, field: "Bust" });
    expect(parseMeasurements({ waist: "0" })).toEqual({ ok: false, field: "Waist" });
    expect(parseMeasurements({ hip: "-3" })).toEqual({ ok: false, field: "Hip" });
    expect(parseMeasurements({ neck: "1200" })).toEqual({ ok: false, field: "Neck" });
  });
  it("ignores keys it doesn't know", () => {
    expect(parseMeasurements({ tail: "4" })).toEqual({ ok: true, sizes: {} });
  });
});

describe("labels and formatting", () => {
  it("labels known and unknown keys", () => {
    expect(measurementLabel("full_length")).toBe("Full (dress) length");
    expect(measurementLabel("cuff_width")).toBe("cuff width");
  });
  it("formats with the unit", () => {
    expect(formatMeasurement(36, "in")).toBe("36 in");
    expect(formatMeasurement(91.5, "cm")).toBe("91.5 cm");
  });
});
