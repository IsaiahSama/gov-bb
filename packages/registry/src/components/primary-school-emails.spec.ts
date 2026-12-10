import type { v2 } from "@govtech-bb/form-types";
import { REGISTRY_COMPONENTS_V2 } from "../v2-components";
import { PrimarySchool } from "./primary-school";
import { SCHOOL_EMAILS, SCHOOL_EMAIL_FALLBACK } from "./primary-school-emails";

const v2PrimarySchool = REGISTRY_COMPONENTS_V2[
  "components/primary-school"
] as Extract<v2.Component, { kind: "choice" }>;

describe("SCHOOL_EMAILS", () => {
  describe.each([
    ["PrimarySchool", PrimarySchool.options],
    ["the v2 components/primary-school (#71)", v2PrimarySchool.options],
  ])("against %s", (_, options) => {
    const optionValues: unknown[] = options.map((o) => o.value);
    const keys: unknown[] = Object.keys(SCHOOL_EMAILS);

    it("has an email entry for every option (no missing keys)", () => {
      const missing = optionValues.filter((v) => !keys.includes(v));
      expect(missing).toEqual([]);
    });

    it("has no orphan keys (every mapped key is a real option)", () => {
      const orphans = keys.filter((k) => !optionValues.includes(k));
      expect(orphans).toEqual([]);
    });
  });

  it("maps every entry to a non-empty @mes.gov.bb or @govtech.bb address", () => {
    const bad = Object.entries(SCHOOL_EMAILS).filter(
      ([, email]) => !email || !/@(mes\.gov\.bb|govtech\.bb)$/.test(email),
    );
    expect(bad).toEqual([]);
  });

  it("preserves the elliot-belgrave -> BoscobelPrimary rename (not a typo)", () => {
    expect(SCHOOL_EMAILS["elliot-belgrave"]).toBe("BoscobelPrimary@mes.gov.bb");
  });

  it("exposes a non-empty fallback address", () => {
    expect(SCHOOL_EMAIL_FALLBACK).toBeTruthy();
    expect(SCHOOL_EMAIL_FALLBACK).toContain("@");
  });
});
