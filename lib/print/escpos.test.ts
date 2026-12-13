import { describe, expect, it } from "vitest";
import { encodeEscPos, toPrinterText } from "./escpos";

describe("printer-safe text", () => {
  it("turns symbols a thermal printer cannot print into plain ASCII", () => {
    expect(toPrinterText("[↑] 2→3 × Burger — “hot” …")).toBe('[^] 2->3 x Burger - "hot" ...');
  });
  it("leaves plain text and other scripts unchanged", () => {
    expect(toPrinterText("1x Miza Burg + Add On Patty")).toBe("1x Miza Burg + Add On Patty");
    expect(toPrinterText("برجر")).toBe("برجر");
  });
  it("the encoded ticket body has no arrow bytes", () => {
    const bytes = encodeEscPos("[↓] 1x Fries", { cut: "none", feedLines: 0 });
    expect(new TextDecoder().decode(bytes)).toContain("[v] 1x Fries");
  });
});
