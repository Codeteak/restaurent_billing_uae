import type { PrismaClient } from "@prisma/client";

/** Add-on groups every new shop starts with. Meal is always there; the rest go with the menu. */
export const DEFAULT_GROUPS = [
  { name: "Add-ons", question: null, askPopup: false, required: false, exclusive: false },
  { name: "Meal", question: "Make it a meal?", askPopup: true, required: false, exclusive: true },
  { name: "Meal drink", question: "Which drink?", askPopup: true, required: true, exclusive: true },
  { name: "Dip (included)", question: "Which dip?", askPopup: true, required: true, exclusive: true },
  { name: "Chips", question: "Which chips?", askPopup: true, required: true, exclusive: true },
  { name: "Chicken or beef", question: "Chicken or beef?", askPopup: true, required: true, exclusive: true },
];

/** Creates only the missing groups: a shop's own settings are never overwritten. */
export async function ensureModifierGroups(db: Pick<PrismaClient, "modifierGroup">) {
  return (await db.modifierGroup.createMany({ data: DEFAULT_GROUPS, skipDuplicates: true })).count;
}
