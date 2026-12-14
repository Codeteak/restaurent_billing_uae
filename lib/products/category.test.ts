import { describe, expect, it } from "vitest";
import { canonicalCategory, categoryResolver, cleanCategory } from "./category";

const existing = ["Beef Burgers", "Drinks", "Loaded Chips"];

describe("product category, whatever the case", () => {
  it("joins an existing category with its existing spelling", () => {
    expect(canonicalCategory("drinks", existing)).toBe("Drinks");
    expect(canonicalCategory("DRINKS", existing)).toBe("Drinks");
    expect(canonicalCategory("  Drinks  ", existing)).toBe("Drinks");
    expect(canonicalCategory("loaded   chips", existing)).toBe("Loaded Chips");
    expect(canonicalCategory("beef burgers", existing)).toBe("Beef Burgers");
  });

  it("keeps a new category as typed (tidied)", () => {
    expect(canonicalCategory("  Hot   Coffee ", existing)).toBe("Hot Coffee");
    expect(canonicalCategory("Milkshakes", [])).toBe("Milkshakes");
  });

  it("empty or blank is empty", () => {
    expect(canonicalCategory("   ", existing)).toBe("");
    expect(cleanCategory(undefined)).toBe("");
  });

  it("an import learns a new category from its first row", () => {
    const resolve = categoryResolver(existing);
    expect(resolve("DRINKS")).toBe("Drinks");
    expect(resolve("Milkshakes")).toBe("Milkshakes");
    expect(resolve("milkshakes")).toBe("Milkshakes");
    expect(resolve(" MILKSHAKES ")).toBe("Milkshakes");
  });
});
