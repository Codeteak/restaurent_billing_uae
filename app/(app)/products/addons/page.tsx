import { AddonsClient } from "@/components/pos/AddonsClient";
import { getAddonsAdminDataAction } from "@/app/actions/modifiers";

export const preferredRegion = "hnd1";
export const dynamic = "force-dynamic";

/** Admin only (the /products prefix is guarded in middleware; the action checks the role too). */
export default async function AddonsPage() {
  const { modifiers, groups, products } = await getAddonsAdminDataAction();
  return <AddonsClient initialModifiers={modifiers} initialGroups={groups} products={products} />;
}
