import { describe, it, expect } from 'vitest'
import {
  calculatePension,
  DEFAULT_PENSION_RATES,
  SERVICE_WARNING_MONTHS,
} from './compute.ts'

describe('calculatePension', () => {
  it('derives months from the service months/years, less no-pay leave', () => {
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2021,
      nopayMonths: 12,
      salary: 60_000,
    })
    // (2021 - 2000) * 12 - 12 = 240
    expect(r.months).toBe(240)
  })

  it('counts from the entered months rather than assuming full years', () => {
    // Started October 2000, stopped January 2001: 3 elapsed months, not a
    // year — the start month keeps the rest of 2000 out of the total.
    expect(
      calculatePension({
        startMonth: 10,
        startYear: 2000,
        endMonth: 1,
        endYear: 2001,
        nopayMonths: 0,
        salary: 60_000,
      }).months,
    ).toBe(3)
    // A mid-year start and stop ten years apart is still a clean 120 months.
    expect(
      calculatePension({
        startMonth: 6,
        startYear: 2000,
        endMonth: 6,
        endYear: 2010,
        nopayMonths: 0,
        salary: 60_000,
      }).months,
    ).toBe(120)
  })

  it('full pension at 600 months equals last annual salary', () => {
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2050,
      nopayMonths: 0,
      salary: 100_000,
    })
    expect(r.months).toBe(600)
    expect(r.fullAnnual).toBe(100_000)
    expect(r.fullMonthly).toBeCloseTo(100_000 / 12)
  })

  it('reduced pension is 75% of full', () => {
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2020,
      nopayMonths: 0,
      salary: 60_000,
    })
    expect(r.reducedAnnual).toBeCloseTo(r.fullAnnual * 0.75)
    expect(r.reducedMonthly).toBeCloseTo(r.reducedAnnual / 12)
  })

  it('gratuity is (full annual / 4) * 12.5', () => {
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2030,
      nopayMonths: 0,
      salary: 80_000,
    })
    expect(r.gratuity).toBeCloseTo((r.fullAnnual / 4) * 12.5)
  })

  it('flags service warning below 10 years (120 months)', () => {
    // 2000 → 2010 is exactly 120 months; 1 month of no-pay leave drops it to 119.
    expect(
      calculatePension({
        startMonth: 1,
        startYear: 2000,
        endMonth: 1,
        endYear: 2010,
        nopayMonths: 1,
        salary: 50_000,
      }).serviceWarning,
    ).toBe(true)
    expect(
      calculatePension({
        startMonth: 1,
        startYear: 2000,
        endMonth: 1,
        endYear: 2010,
        nopayMonths: 0,
        salary: 50_000,
      }).serviceWarning,
    ).toBe(false)
    expect(SERVICE_WARNING_MONTHS).toBe(120)
  })

  it('caps pensionable service at 600 months so the pension never exceeds salary', () => {
    // 2000 → 2100 is 1200 months; it must be capped to 600.
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2100,
      nopayMonths: 0,
      salary: 100_000,
    })
    expect(r.months).toBe(600)
    expect(r.fullAnnual).toBe(100_000)
  })

  it('never returns a negative pension when no-pay leave exceeds gross service', () => {
    // 5 years = 60 months of service, but 100 months of no-pay leave.
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2005,
      nopayMonths: 100,
      salary: 60_000,
    })
    expect(r.months).toBe(0)
    expect(r.fullAnnual).toBe(0)
    expect(r.gratuity).toBe(0)
  })

  it('known case: 240 months @ $60k → $24k annual full, $75k gratuity', () => {
    const r = calculatePension({
      startMonth: 1,
      startYear: 2000,
      endMonth: 1,
      endYear: 2020,
      nopayMonths: 0,
      salary: 60_000,
    })
    expect(r.fullAnnual).toBe(24_000)
    expect(r.gratuity).toBe(75_000)
  })
})

describe('calculatePension with rates', () => {
  it('gives exactly the result from before #4071 with the in-code rates', () => {
    // The formula as it was when the rates were constants in this file.
    const before = (months: number, salary: number) => {
      const fullAnnual = (months / 600) * salary
      return {
        fullAnnual,
        reducedAnnual: fullAnnual * 0.75,
        gratuity: (fullAnnual / 4) * 12.5,
        serviceWarning: months < 120,
      }
    }
    for (const salary of [1, 12_345.67, 60_000, 98_765, 250_000.01])
      for (const span of [1, 7, 119, 120, 121, 333, 599, 600, 601, 1200]) {
        const r = calculatePension(
          {
            startMonth: 1,
            startYear: 1950,
            endMonth: 1 + (span % 12),
            endYear: 1950 + Math.floor(span / 12),
            nopayMonths: 0,
            salary,
          },
          DEFAULT_PENSION_RATES,
        )
        expect(r).toMatchObject(before(Math.min(span, 600), salary))
      }
  })

  it('uses the rates it is given', () => {
    const r = calculatePension(
      {
        startMonth: 1,
        startYear: 2000,
        endMonth: 1,
        endYear: 2050,
        nopayMonths: 0,
        salary: 60_000,
      },
      {
        maxPensionableMonths: 480,
        serviceWarningMonths: 500,
        reducedPensionFraction: 0.8,
        gratuityMultiplier: 10,
      },
    )
    // 600 months capped to 480: the full salary.
    expect(r.months).toBe(480)
    expect(r.fullAnnual).toBe(60_000)
    expect(r.reducedAnnual).toBe(48_000)
    expect(r.gratuity).toBeCloseTo(60_000 * 0.2 * 10)
    expect(r.serviceWarning).toBe(true)
  })
})
