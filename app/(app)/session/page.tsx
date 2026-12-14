import { SessionClient } from "@/components/pos/SessionClient";
import { getSession } from "@/lib/auth/session";

export const preferredRegion = "hnd1";

export default async function SessionPage() {
  const user = await getSession();
  return <SessionClient isAdmin={user?.role === "ADMIN"} />;
}
