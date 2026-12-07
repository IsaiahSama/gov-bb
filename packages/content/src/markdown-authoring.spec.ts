import { describe, expect, it } from "vitest";
import { isSafeContentUrl } from "./markdown-authoring";

describe("markdown authoring contract", () => {
  it("allows the same relative and explicit protocols as landing", () => {
    expect(isSafeContentUrl("/services/start")).toBe(true);
    expect(isSafeContentUrl("#apply")).toBe(true);
    expect(isSafeContentUrl("https://gov.bb")).toBe(true);
    expect(isSafeContentUrl("tel:+12465351000")).toBe(true);
    expect(isSafeContentUrl("javascript:alert(1)")).toBe(false);
  });
});
