/**
 * Process Return is always allowed for remaining qty (including qty === 1
 * and single-item bills). Prefer a proper Return record + DailySalesSummary
 * credit over mutating the immutable invoice via edit.
 *
 * Kept as a pure helper for UI / tests so callers never block a clean return.
 */
export function shouldEditInsteadOfReturn(_input?: {
  orderStatus: string;
  lines: Array<{ id: string; qty: number; returnedQty?: number }>;
  returnItems: Array<{ orderItemId: string; qty: number }>;
}): boolean {
  void _input;
  return false;
}

/** Remaining returnable units for a line (never negative). */
export function remainingReturnQty(
  purchasedQty: number,
  alreadyReturnedQty: number
): number {
  return Math.max(0, purchasedQty - alreadyReturnedQty);
}

/** True when every sold unit across the bill is covered by prior + this return. */
export function isFullOrderReturn(input: {
  lines: Array<{ id: string; qty: number }>;
  alreadyReturned: Map<string, number> | Record<string, number>;
  returnItems: Array<{ orderItemId: string; qty: number }>;
}): boolean {
  const prior =
    input.alreadyReturned instanceof Map
      ? input.alreadyReturned
      : new Map(Object.entries(input.alreadyReturned));
  const req = new Map(input.returnItems.map((r) => [r.orderItemId, r.qty]));
  return input.lines.every((line) => {
    const p = prior.get(line.id) || 0;
    const q = req.get(line.id) || 0;
    return p + q >= line.qty;
  });
}
