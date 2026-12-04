import { DataSource, QueryRunner } from "typeorm";
import { AddCamsDeliveredAtToFormSubmissions1796400240000 } from "@govtech-bb/database";

const HAS_DB = !!process.env.DB_HOST;

// Every statement runs inside a transaction we always roll back, so the
// developer's real form_submissions data is left as we found it (see
// seed-service-status.smoke.spec.ts).
(HAS_DB ? describe : describe.skip)(
  "AddCamsDeliveredAtToFormSubmissions migration (smoke)",
  () => {
    let dataSource: DataSource;
    let qr: QueryRunner;
    const migration = new AddCamsDeliveredAtToFormSubmissions1796400240000();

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
      // The table as it is before this migration: only the columns it reads.
      await qr.query(`DROP TABLE IF EXISTS "form_submissions" CASCADE`);
      await qr.query(`
        CREATE TABLE "form_submissions" (
          "reference_code" varchar(64) PRIMARY KEY,
          "submitted_at" TIMESTAMP
        )`);
      await qr.query(`
        INSERT INTO "form_submissions" ("reference_code", "submitted_at") VALUES
          ('SUBMITTED', '2026-11-01 10:00:00'),
          ('UNPAID', NULL)`);
    });

    afterEach(async () => {
      await qr.rollbackTransaction();
      await qr.release();
    });

    async function stampOf(reference: string): Promise<string | null> {
      const rows = await qr.query(
        `SELECT "cams_delivered_at"::text AS stamp FROM "form_submissions" WHERE "reference_code" = $1`,
        [reference],
      );
      return rows[0].stamp;
    }

    // The backfill is what keeps every old case answering "received" (#3714).
    it("stamps a submitted row with its submitted_at, so it keeps the received it had", async () => {
      await migration.up(qr);
      expect(await stampOf("SUBMITTED")).toBe("2026-11-01 10:00:00");
    });

    it("leaves a row that is still waiting on payment unstamped", async () => {
      await migration.up(qr);
      expect(await stampOf("UNPAID")).toBeNull();
    });

    it("drops the column on down", async () => {
      await migration.up(qr);
      await migration.down(qr);
      const cols = await qr.query(
        `SELECT 1 FROM information_schema.columns WHERE table_name = 'form_submissions' AND column_name = 'cams_delivered_at'`,
      );
      expect(cols).toHaveLength(0);
    });
  },
);
