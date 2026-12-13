import { describe, expect, it } from "vitest";
import { encodeEscPos, toPrinterText } from "./escpos";

describe("printer-safe text", () => {
  it("turns symbols a thermal printer cannot print into plain ASCII", () => {
    expect(toPrinterText("[↑] 2→3 × Burger — “hot” …")).toBe('[^] 2->3 x Burger - "hot" ...');
  });
  it("leaves plain text unchanged", () => {
    expect(toPrinterText("1x Miza Burg + Add On Patty")).toBe("1x Miza Burg + Add On Patty");
    expect(toPrinterText("Café")).toBe("Café");
  });
  it("removes Arabic (printed as junk on thermal printers), keeping the English", () => {
    const w = 30;
    const c = (t: string) => {
      const left = Math.floor((w - t.length) / 2);
      return " ".repeat(left) + t + " ".repeat(w - t.length - left);
    };
    const receipt = [
      c("CAFE MIZA"),
      c("كافيه ميزا"),
      c("TAX INVOICE"),
      c("فاتورة ضريبية"),
      "Smash Burg 39.00".padEnd(w),
      "  برجر".padEnd(w),
      c("Thank you / شكراً"),
    ].join("\n");
    const out = toPrinterText(receipt).split("\n");
    expect(out).toEqual([c("CAFE MIZA"), c("TAX INVOICE"), "Smash Burg 39.00".padEnd(w), c("Thank you")]);
    expect(/[\u0600-\u06FF]/.test(out.join(""))).toBe(false);
  });
  it("the encoded ticket body has no arrow bytes", () => {
    const bytes = encodeEscPos("[↓] 1x Fries", { cut: "none", feedLines: 0 });
    expect(new TextDecoder().decode(bytes)).toContain("[v] 1x Fries");
  });
});
