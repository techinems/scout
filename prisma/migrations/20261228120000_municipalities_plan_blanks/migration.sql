-- AlterTable
ALTER TABLE "Mission" ADD COLUMN     "planBlanks" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- CreateTable
CREATE TABLE "Municipality" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "state" TEXT NOT NULL,
    "key" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "localEmsName" TEXT NOT NULL DEFAULT '',
    "localEmsDispatchPhone" TEXT NOT NULL DEFAULT '',
    "localEmsPocName" TEXT NOT NULL DEFAULT '',
    "localEmsPocPhone" TEXT NOT NULL DEFAULT '',

    CONSTRAINT "Municipality_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "MunicipalityNote" (
    "id" TEXT NOT NULL,
    "municipalityId" TEXT NOT NULL,
    "text" TEXT NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "MunicipalityNote_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Municipality_key_key" ON "Municipality"("key");

-- CreateIndex
CREATE INDEX "MunicipalityNote_municipalityId_idx" ON "MunicipalityNote"("municipalityId");

-- AddForeignKey
ALTER TABLE "MunicipalityNote" ADD CONSTRAINT "MunicipalityNote_municipalityId_fkey" FOREIGN KEY ("municipalityId") REFERENCES "Municipality"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "MunicipalityNote" ADD CONSTRAINT "MunicipalityNote_createdById_fkey" FOREIGN KEY ("createdById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

