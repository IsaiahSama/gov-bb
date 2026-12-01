import { MigrationInterface, QueryRunner } from "typeorm";

/**
 * Delete the `service_status` row keyed `apply-to-the-barbados-youthadvance-corps`,
 * and that key's `service_status_audit_log` rows.
 *
 * The frozen seed (#1650) gave the old work-employment BYAC page this row as
 * `enabled`. That page has no form, so its key is its content slug. The new
 * BYAC application form (#3957) and its start page (#3958) use the same string
 * as their `form_id`. Landing and the forms API look a service up by
 * `form_id ?? slug`, and `enabled` overrides `visibility` (ADR 0110). So the
 * row makes the new preview form, its start page and the youth category
 * public.
 *
 * Deleting the row does not change the old page. With no row it falls back to
 * its frontmatter, which has no `visibility`, so it stays public. Where landing
 * reads pages from api_v2, a row does not gate a page at all.
 *
 * The audit rows go too, as in DeleteSupersededEnvironmentalHealthForms1787942065564.
 * They record the old page, and the new form reuses the key. If they stayed,
 * the feature-flagging history would open the form's history with the seed's
 * `enabled` entry. The status enum has no `deleted` value, so the deletion
 * itself cannot be audited.
 *
 * This must reach every environment before #3957 or #3958 deploys there.
 * Landing does not wait for the API deploy that runs migrations, and api_v2's
 * `import-estate` applies `service_status` when it imports pages.
 *
 * At go-live, set the recipe and the start page to `public`. No row is needed.
 */
export class DeleteByacServiceStatusRow1796142059129 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const table of TABLES) {
      await queryRunner.query(`DELETE FROM "${table}" WHERE "slug" = $1`, [
        BYAC_KEY,
      ]);
    }
  }

  /**
   * Intentionally empty. Putting the `enabled` row back would make the BYAC
   * preview form public again, and a delete keeps no audit rows to restore.
   */
  public async down(): Promise<void> {
    // Intentionally empty. See above.
  }
}

const BYAC_KEY = "apply-to-the-barbados-youthadvance-corps";

const TABLES = ["service_status", "service_status_audit_log"];
