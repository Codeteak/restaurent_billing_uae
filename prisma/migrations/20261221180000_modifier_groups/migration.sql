-- Add-on groups with their own settings, default choices, and "offered with any of a group".
-- Additive: existing add-ons, items, prices and bills are unchanged.
SET lock_timeout = '5s';

CREATE TABLE IF NOT EXISTS "ModifierGroup" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "question" TEXT,
    "askPopup" BOOLEAN NOT NULL DEFAULT false,
    "required" BOOLEAN NOT NULL DEFAULT false,
    "exclusive" BOOLEAN NOT NULL DEFAULT false,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "ModifierGroup_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "ModifierGroup_name_key" ON "ModifierGroup"("name");
-- Shut the Supabase Data API out, like every other table
ALTER TABLE "ModifierGroup" ENABLE ROW LEVEL SECURITY;

ALTER TABLE "Modifier" ADD COLUMN IF NOT EXISTS "isDefault" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "Modifier" ADD COLUMN IF NOT EXISTS "requiresGroup" TEXT;

-- The groups a shop already uses, behaving exactly as today (a must-choose group opens the popup)
INSERT INTO "ModifierGroup" ("id", "name", "askPopup", "required", "exclusive")
SELECT 'mg_' || md5("groupName"), "groupName", bool_or("required"), bool_and("required"), bool_and("exclusive")
FROM "Modifier" GROUP BY "groupName"
ON CONFLICT DO NOTHING;

-- Every shop has the Meal group; a shop that already has one keeps its own
INSERT INTO "ModifierGroup" ("id", "name", "question", "askPopup", "required", "exclusive") VALUES
  ('mg_' || md5('Meal'), 'Meal', 'Make it a meal?', true, false, true),
  ('mg_' || md5('Meal drink'), 'Meal drink', 'Which drink?', true, true, true)
ON CONFLICT DO NOTHING;
