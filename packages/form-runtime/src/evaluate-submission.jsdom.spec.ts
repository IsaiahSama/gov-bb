// @vitest-environment jsdom

// The verdict's spec again, in a browser's globals: given the same
// definition, answers and `today`, it reaches the same verdict as in Node.
import "./evaluate-submission.spec";

it("runs in jsdom", () => {
  expect(navigator.userAgent).toMatch(/jsdom/);
});
