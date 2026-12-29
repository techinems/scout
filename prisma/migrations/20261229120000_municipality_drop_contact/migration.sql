-- Points of contact change too often to keep per town. Missions still have theirs.
ALTER TABLE "Municipality" DROP COLUMN "localEmsPocName",
DROP COLUMN "localEmsPocPhone";
