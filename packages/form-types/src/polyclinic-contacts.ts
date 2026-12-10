/**
 * The canonical Environmental Health contact line for every serving polyclinic,
 * keyed by the **resolved** catchment name — the same name `{polyclinic}`
 * renders. The single source for both sides of `{polyclinicContact}`: the API
 * reads one row by resolved catchment (`CATCHMENT_CONTACT` in
 * `apps/api/src/catchment/polyclinic-routing.ts` is this map), and the
 * all-clinics fallback is derived from its values, so the routed single line
 * and the fallback cannot drift. v1 reads it through packages/form-conditions,
 * v2 through form-runtime's `polyclinicContactItems` (#67).
 *
 * Keyed rather than a flat list because the key is what the API resolves by;
 * recovering it from the line text would make the prose format load-bearing.
 * Order is alphabetical and is the order the fallback list renders in.
 *
 * NOTE: these names normalise the authored copy ("Randall", "Winston Scott",
 * "St. Phillip", "… and …") to the routing/GeoJSON spellings ("Randal", "Sir
 * Winston Scott", "St. Philip", "… & …") so the contact section always agrees
 * with the `{polyclinic}` name in the same confirmation body (#254).
 */
export const POLYCLINIC_CONTACTS: Record<string, string> = {
  "Branford Taitt Polyclinic":
    "Branford Taitt Polyclinic - [(246) 536-3720](tel:+12465363720), [EHD.BTPC@health.gov.bb](mailto:EHD.BTPC@health.gov.bb)",
  "David Thompson Health & Social Services Complex":
    "David Thompson Health & Social Services Complex - [(246) 536-4453](tel:+12465364453), [DTHSSC.EHD@health.gov.bb](mailto:DTHSSC.EHD@health.gov.bb)",
  "Eunice Gibson Polyclinic":
    "Eunice Gibson Polyclinic - [(246) 536-4033](tel:+12465364033), [EuniceGibsonEHD@health.gov.bb](mailto:EuniceGibsonEHD@health.gov.bb)",
  "Maurice Byer Polyclinic":
    "Maurice Byer Polyclinic - [(246) 536-3214](tel:+12465363214), [MBPC.apps@health.gov.bb](mailto:MBPC.apps@health.gov.bb)",
  "Randal Phillips Polyclinic":
    "Randal Phillips Polyclinic - [(246) 536-4338](tel:+12465364338), [RPPC.EHD@health.gov.bb](mailto:RPPC.EHD@health.gov.bb)",
  "Sir Winston Scott Polyclinic":
    "Sir Winston Scott Polyclinic - [(246) 536-3476](tel:+12465363476), [EHD.WSPC@health.gov.bb](mailto:EHD.WSPC@health.gov.bb)",
  "St. Philip Polyclinic":
    "St. Philip Polyclinic - [(246) 536-4240](tel:+12465364240), [StPhilipEHD@health.gov.bb](mailto:StPhilipEHD@health.gov.bb)",
};
