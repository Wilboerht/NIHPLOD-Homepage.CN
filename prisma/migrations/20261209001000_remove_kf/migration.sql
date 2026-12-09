-- Remove historical WeCom Customer Service test data and dependencies.
-- Production preflight confirmed KfIdentityLink and KF consent events are empty.
DELETE FROM "ConsentEvent" WHERE "project" = 'KF';

DROP TABLE IF EXISTS "KfIdentityLink";

ALTER TYPE "ConsentEventProject" RENAME TO "ConsentEventProject_old";

CREATE TYPE "ConsentEventProject" AS ENUM ('MAIN', 'POINTS', 'SKIN', 'BA', 'RECRUIT', 'UNKNOWN');

ALTER TABLE "ConsentEvent" ALTER COLUMN "project" DROP DEFAULT;

ALTER TABLE "ConsentEvent"
    ALTER COLUMN "project" TYPE "ConsentEventProject"
    USING ("project"::text::"ConsentEventProject");

ALTER TABLE "ConsentEvent" ALTER COLUMN "project" SET DEFAULT 'UNKNOWN';

DROP TYPE "ConsentEventProject_old";
