-- Models read permission (MLOPS-08). The columns are idempotent (ADD COLUMN IF
-- NOT EXISTS) and only gain defaulted or nullable values, so they apply over
-- existing data. The backfill below is a ONE-TIME grant applied once by Prisma:
-- re-applying it manually after permissions were revoked would re-grant them.
-- Rolling the application back reopens access (the older release ignores the new
-- column and lets members use Models/MLflow again). Existing organization
-- memberships keep readModels = false and deployModels is untouched (write
-- already implies read in the effective result).
--
-- Manual rollback of the schema (not run by Prisma):
--   ALTER TABLE "OrganizationMembership" DROP COLUMN IF EXISTS "readModels";
--   ALTER TABLE "GroupMembership" DROP COLUMN IF EXISTS "readModels";
--   ALTER TABLE "PlatformAdministrativeAuditEvent" DROP COLUMN IF EXISTS "readModels";

-- AlterTable
ALTER TABLE "OrganizationMembership" ADD COLUMN IF NOT EXISTS "readModels" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "GroupMembership" ADD COLUMN IF NOT EXISTS "readModels" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "PlatformAdministrativeAuditEvent" ADD COLUMN IF NOT EXISTS "readModels" BOOLEAN;

-- Backfill: before this change every group member of an organization with the
-- Models section on could read it, so keep that access for them.
UPDATE "GroupMembership" gm SET "readModels" = true
  FROM "Organization" o WHERE o.id = gm."organizationId" AND o."mlEnabled" = true;
