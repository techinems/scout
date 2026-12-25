-- CreateEnum
CREATE TYPE "AccessRequestStatus" AS ENUM ('PENDING', 'APPROVED', 'REJECTED');

-- AlterTable
ALTER TABLE "User" ADD COLUMN     "badgeNumber" TEXT,
ADD COLUMN     "firstName" TEXT,
ADD COLUMN     "isActive" BOOLEAN NOT NULL DEFAULT true,
ADD COLUMN     "lastName" TEXT,
ADD COLUMN     "lastPushedAt" TIMESTAMP(3),
ADD COLUMN     "managedByUserman" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN     "mergedIntoId" TEXT,
ADD COLUMN     "phone" TEXT,
ADD COLUMN     "usermanVersion" BIGINT,
ALTER COLUMN "email" DROP NOT NULL;

-- AlterTable: every existing role gets a slug from its name. System roles go
-- first so they get the plain slug the seed looks them up by; a name that
-- collides after that is numbered ("medic", "medic-2").
ALTER TABLE "Role" ADD COLUMN     "slug" TEXT;

DO $$
DECLARE
  r RECORD;
  base TEXT;
  candidate TEXT;
  n INTEGER;
BEGIN
  FOR r IN SELECT "id", "name" FROM "Role" ORDER BY "isSystem" DESC, "name", "id" LOOP
    base := trim(BOTH '-' FROM regexp_replace(lower(r."name"), '[^a-z0-9]+', '-', 'g'));
    IF base = '' THEN base := 'role'; END IF;
    candidate := base;
    n := 1;
    WHILE EXISTS (SELECT 1 FROM "Role" WHERE "slug" = candidate) LOOP
      n := n + 1;
      candidate := base || '-' || n;
    END LOOP;
    UPDATE "Role" SET "slug" = candidate WHERE "id" = r."id";
  END LOOP;
END $$;

ALTER TABLE "Role" ALTER COLUMN "slug" SET NOT NULL;

-- CreateTable
CREATE TABLE "AccessRequest" (
    "id" TEXT NOT NULL,
    "issuer" TEXT NOT NULL,
    "sub" TEXT NOT NULL,
    "email" TEXT,
    "name" TEXT,
    "status" "AccessRequestStatus" NOT NULL DEFAULT 'PENDING',
    "firstSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "lastSeenAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "AccessRequest_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "AuditEvent" (
    "id" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "actor" TEXT NOT NULL,
    "action" TEXT NOT NULL,
    "targetId" TEXT NOT NULL,
    "details" JSONB NOT NULL DEFAULT '{}',

    CONSTRAINT "AuditEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "AccessRequest_status_lastSeenAt_idx" ON "AccessRequest"("status", "lastSeenAt");

-- CreateIndex
CREATE UNIQUE INDEX "AccessRequest_issuer_sub_key" ON "AccessRequest"("issuer", "sub");

-- CreateIndex
CREATE INDEX "AuditEvent_targetId_createdAt_idx" ON "AuditEvent"("targetId", "createdAt");

-- CreateIndex
CREATE INDEX "AuditEvent_createdAt_idx" ON "AuditEvent"("createdAt");

-- CreateIndex
CREATE INDEX "User_mergedIntoId_idx" ON "User"("mergedIntoId");

-- CreateIndex
CREATE UNIQUE INDEX "Role_slug_key" ON "Role"("slug");

-- AddForeignKey
ALTER TABLE "User" ADD CONSTRAINT "User_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
