import { redirect } from "next/navigation";
import { getSession } from "@/lib/auth/session";

export const preferredRegion = "hnd1";

export default async function HomePage() {
  const session = await getSession();
  redirect(session ? "/pos" : "/login");
}
