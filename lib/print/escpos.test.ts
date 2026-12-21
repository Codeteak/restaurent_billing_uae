import { describe, expect, it } from "vitest";
import { encodeEscPos, estimatePrintMs, toPrinterText, PRINT_MS_PER_LINE } from "./escpos";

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

describe("token line", () => {
  const enc = (t: string) => [...encodeEscPos(t, { cut: "none", feedLines: 0 })].slice(5); // after init + align
  const str = (b: number[]) => String.fromCharCode(...b);
  const ticket = (token: string, w = 30) => ["SHOP".padEnd(w), `TOKEN #${token}`.padStart(20).padEnd(w), "1x Fries".padEnd(w)].join("\n");

  it("is one bold, double-size, centred line, then back to normal", () => {
    const out = str(enc(ticket("12")));
    expect(out).toBe("SHOP".padEnd(30) + "\n" + " ".repeat(6) + "\x1b!\x38TOKEN #12\n\x1b!\x00" + "1x Fries".padEnd(30));
  });
  it("sits in the middle of the text on every paper size (never the printer's own centring)", () => {
    for (const w of [30, 32, 48]) {
      for (const t of ["1", "12", "999", "1234567890"]) {
        const out = str(enc(ticket(t, w)));
        const m = /\n( *)\x1b!([\s\S])TOKEN/.exec(out)!;
        const cols = (7 + t.length) * (m[2]!.charCodeAt(0) & 0x20 ? 2 : 1);
        const left = m[1]!.length;
        expect(Math.abs(w - cols - left - left)).toBeLessThanOrEqual(1);
        expect(out).not.toContain("\x1ba");
      }
    }
  });
  it("a very long token is not printed wider than the paper", () => {
    for (const w of [30, 32, 48]) {
      for (const t of ["1", "999", "12345", "1234567890"]) {
        const mode = /\x1b!([\s\S])TOKEN/.exec(str(enc(ticket(t, w))))![1]!.charCodeAt(0);
        expect((7 + t.length) * (mode & 0x20 ? 2 : 1)).toBeLessThanOrEqual(w);
      }
    }
  });
  it("only the ticket's own token is enlarged, not the same words in a note", () => {
    const out = str(enc(`${ticket("7")}\nTOKEN #8`));
    expect(out.split("\x1b!\x38").length - 1).toBe(1);
    expect(out.endsWith("\nTOKEN #8")).toBe(true);
  });
  it("text without a token is unchanged, and the print time counts the taller line", () => {
    expect(str(enc("DAILY CLOSING\nTotal"))).toBe("DAILY CLOSING\nTotal");
    expect(estimatePrintMs(ticket("7")) - estimatePrintMs("a\nb\nc")).toBe(PRINT_MS_PER_LINE);
  });
});
