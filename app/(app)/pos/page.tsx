import { PosTerminal } from "@/components/pos/PosTerminal";

export const preferredRegion = "hnd1";

export default function PosPage() {
  // Admin and cashier can both give a bill discount (the order actions log every change)
  return <PosTerminal />;
}
