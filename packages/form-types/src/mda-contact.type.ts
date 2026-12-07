/**
 * The MDA/department contact directory entry's address (issue #607) — the
 * single source for the `@govtech-bb/database` entity's address column.
 */

/** A postal address on an MDA contact. */
export interface MdaContactAddress {
  line1: string;
  line2?: string;
  city: string;
  country?: string;
}
