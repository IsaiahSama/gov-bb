import { DataSource, QueryRunner } from "typeorm";
import {
  DeleteByacServiceStatusRow1796142059129,
  SeedServiceStatus1783520007424,
} from "@govtech-bb/database";

const HAS_DB = !!process.env.DB_HOST;
const BYAC_KEY = "apply-to-the-barbados-youthadvance-corps";

// Every statement runs inside a transaction we always roll back, so the
// developer's real service_status data is left as we found it (see
// seed-service-status.smoke.spec.ts).
(HAS_DB ? describe : describe.skip)(
  "DeleteByacServiceStatusRow migration (smoke)",
  () => {
    let dataSource: DataSource;
    let qr: QueryRunner;

    beforeAll(async () => {
      dataSource = new DataSource({
        type: "postgres",
        host: process.env.DB_HOST,
        port: parseInt(process.env.DB_PORT ?? "5432", 10),
        username: process.env.DB_USERNAME,
        password: process.env.DB_PASSWORD,
        database: process.env.DB_NAME,
        entities: [],
        synchronize: false,
      });
      await dataSource.initialize();
    });

    afterAll(async () => {
      if (dataSource?.isInitialized) await dataSource.destroy();
    });

    beforeEach(async () => {
      qr = dataSource.createQueryRunner();
      await qr.startTransaction();

      // Rebuild the current schema and run the real seed, so the test starts
      // from what every environment has: the BYAC row as `enabled`.
      await qr.query(`DROP TABLE IF EXISTS "service_status_audit_log"`);
      await qr.query(`DROP TABLE IF EXISTS "service_status"`);
      await qr.query(`DROP TYPE IF EXISTS "service_status_enum"`);
      await qr.query(`CREATE EXTENSION IF NOT EXISTS "uuid-ossp"`);
      await qr.query(
        `CREATE TYPE "service_status_enum" AS ENUM('enabled', 'form_disabled', 'disabled')`,
      );
      await qr.query(`
        CREATE TABLE "service_status" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "slug" varchar(100) NOT NULL,
          "status" "service_status_enum" NOT NULL DEFAULT 'enabled'
        )`);
      await qr.query(
        `CREATE UNIQUE INDEX "ix_service_status_slug" ON "service_status" ("slug")`,
      );
      await qr.query(`
        CREATE TABLE "service_status_audit_log" (
          "id" uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
          "slug" varchar(100) NOT NULL,
          "old_state" "service_status_enum",
          "new_state" "service_status_enum" NOT NULL,
          "author" varchar(255) NOT NULL,
          "changed_at" TIMESTAMP NOT NULL DEFAULT NOW()
        )`);
      await new SeedServiceStatus1783520007424().up(qr);
    });

    afterEach(async () => {
      await qr.rollbackTransaction();
      await qr.release();
    });

    const migration = new DeleteByacServiceStatusRow1796142059129();

    async function statusOf(slug: string): Promise<string | undefined> {
      const rows = await qr.query(
        `SELECT status FROM service_status WHERE slug = $1`,
        [slug],
      );
      return rows[0]?.status;
    }

    async function total(table: string, slug?: string): Promise<number> {
      const rows = slug
        ? await qr.query(
            `SELECT count(*)::int AS n FROM "${table}" WHERE slug = $1`,
            [slug],
          )
        : await qr.query(`SELECT count(*)::int AS n FROM "${table}"`);
      return rows[0].n;
    }

    it("deletes only the BYAC row", async () => {
      expect(await statusOf(BYAC_KEY)).toBe("enabled");
      const before = await total("service_status");

      await migration.up(qr);

      expect(await statusOf(BYAC_KEY)).toBeUndefined();
      expect(await total("service_status")).toBe(before - 1);
    });

    it("deletes only the BYAC audit rows", async () => {
      // A later admin toggle adds a second audit row for the key.
      await qr.query(
        `INSERT INTO service_status_audit_log (slug, old_state, new_state, author)
         VALUES ($1, 'enabled', 'disabled', 'test'), ($1, 'disabled', 'enabled', 'test')`,
        [BYAC_KEY],
      );
      const byac = await total("service_status_audit_log", BYAC_KEY);
      expect(byac).toBe(3);
      const before = await total("service_status_audit_log");

      await migration.up(qr);

      expect(await total("service_status_audit_log", BYAC_KEY)).toBe(0);
      expect(await total("service_status_audit_log")).toBe(before - byac);
    });

    it("is a no-op when the rows are already gone", async () => {
      await migration.up(qr);
      const status = await total("service_status");
      const audit = await total("service_status_audit_log");

      await migration.up(qr);

      expect(await total("service_status")).toBe(status);
      expect(await total("service_status_audit_log")).toBe(audit);
    });
  },
);
