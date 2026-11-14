-- AlterTable
ALTER TABLE "Mission" ADD COLUMN     "facilityChoices" JSONB NOT NULL DEFAULT '{}',
ADD COLUMN     "localEmsStagingName" TEXT NOT NULL DEFAULT '';
