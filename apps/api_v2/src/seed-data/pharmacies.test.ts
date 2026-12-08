import { describe, expect, it } from "vitest";
import { parseSeedCollection } from "../collection-import";
import { PHARMACIES } from "./pharmacies";

describe("the pharmacies seed collection (#3206)", () => {
  it("stores each record as the seed has it, keyed by its slug", () => {
    const { records } = parseSeedCollection(PHARMACIES);
    expect(records.size).toBe(163);
    expect([...records.values()]).toEqual(PHARMACIES.records);
    for (const [key, data] of records) expect(data.slug).toBe(key);
  });
});
