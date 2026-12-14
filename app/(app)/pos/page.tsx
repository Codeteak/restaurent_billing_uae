import { PosTerminal } from "@/components/pos/PosTerminal";
import { getSession } from "@/lib/auth/session";

export const preferredRegion = "hnd1";

export default async function PosPage() {
  // Discount controls are admin-only (the order actions enforce it too)
  const user = await getSession();
  return <PosTerminal isAdmin={user?.role === "ADMIN"} />;
}
