import type { Pharmacy } from '../-data/pharmacies'

export function findPharmacyBySlug(
  pharmacies: ReadonlyArray<Pharmacy>,
  slug: string,
): Pharmacy | undefined {
  return pharmacies.find((pharmacy) => pharmacy.slug === slug)
}
