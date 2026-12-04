import { fileTypesRunner, itemMaxSizeRunner, maxSizeRunner } from "./file";

const cfg = (value?: unknown, error?: string) => ({ value, error });

const file = (name: string, size: number, type?: string) => ({
  name,
  size,
  type,
});

// A crafted submission can put anything in a file value. None of these is a
// file, so each must fail the rule: not throw (a 500 on submit), not pass.
const MALFORMED_ENTRIES: unknown[] = [
  "x",
  {},
  null,
  { key: 1 },
  { name: 5, size: 1 },
  { name: "a.pdf" },
  { name: "a.pdf", size: "1" },
  { name: "a.pdf", size: 1, type: 5 },
];

describe("fileTypesRunner", () => {
  it("passes when all files have allowed extension", () => {
    expect(
      fileTypesRunner(
        [file("doc.pdf", 100, "application/pdf")],
        cfg([".pdf", ".jpg"]),
        {},
      ),
    ).toBeNull();
  });

  it("passes when file mime type matches", () => {
    expect(
      fileTypesRunner(
        [file("image.jpg", 100, ".jpg")],
        cfg([".pdf", ".jpg"]),
        {},
      ),
    ).toBeNull();
  });

  it("fails when file extension not in allowed list", () => {
    expect(
      fileTypesRunner([file("virus.exe", 100)], cfg([".pdf", ".jpg"]), {}),
    ).toBe("Allowed file types: .pdf, .jpg");
  });

  it("passes for empty file list", () => {
    expect(fileTypesRunner([], cfg([".pdf"]), {})).toBeNull();
  });

  it("returns null when config.value is not an array", () => {
    expect(
      fileTypesRunner([file("a.exe", 100)], cfg(undefined), {}),
    ).toBeNull();
  });

  it("uses custom error", () => {
    expect(
      fileTypesRunner([file("bad.exe", 100)], cfg([".pdf"], "Bad type"), {}),
    ).toBe("Bad type");
  });

  it("returns an error when first file passes but second file fails", () => {
    expect(
      fileTypesRunner(
        [file("ok.pdf", 100), file("bad.exe", 200)],
        cfg([".pdf", ".jpg"]),
        {},
      ),
    ).toBe("Allowed file types: .pdf, .jpg");
  });

  it("fails for a file with no extension and no matching mime type", () => {
    expect(
      fileTypesRunner([file("README", 100)], cfg([".pdf", ".jpg"]), {}),
    ).toBe("Allowed file types: .pdf, .jpg");
  });

  it("fails for a file with no extension even when mime type is undefined", () => {
    expect(
      fileTypesRunner(
        [file("Makefile", 50, undefined)],
        cfg([".txt", ".md"]),
        {},
      ),
    ).toBe("Allowed file types: .txt, .md");
  });

  it("passes for a file with no extension when mime type matches allowed list", () => {
    expect(
      fileTypesRunner([file("README", 100, ".pdf")], cfg([".pdf"]), {}),
    ).toBeNull();
  });

  it.each(MALFORMED_ENTRIES)("fails a malformed entry %j", (entry) => {
    expect(fileTypesRunner([entry], cfg([".pdf"]), {})).toBe(
      "Allowed file types: .pdf",
    );
  });

  it("handles non-array value gracefully (returns null for empty file list)", () => {
    expect(fileTypesRunner("not-an-array", cfg([".pdf"]), {})).toBeNull();
  });

  // The allowlist may be authored as dotted extensions, bare extensions, or
  // MIME types; a file is accepted by extension or by verbatim MIME type.
  it("accepts a dotless extension allowlist", () => {
    expect(
      fileTypesRunner([file("doc.pdf", 100)], cfg(["pdf", "jpg"]), {}),
    ).toBeNull();
  });

  it("accepts a MIME-type allowlist even when the file has no reported type", () => {
    expect(
      fileTypesRunner([file("doc.pdf", 100, "")], cfg(["application/pdf"]), {}),
    ).toBeNull();
  });

  it("accepts a file by verbatim MIME type when it has no extension", () => {
    expect(
      fileTypesRunner([file("logo", 100, "image/png")], cfg(["image/png"]), {}),
    ).toBeNull();
  });

  it("still rejects a disallowed file under a dotless allowlist", () => {
    expect(fileTypesRunner([file("virus.exe", 100)], cfg(["pdf"]), {})).toBe(
      "Allowed file types: pdf",
    );
  });

  // #2708: image/jpeg reduces to the subtype "jpeg", but the usual extension
  // is ".jpg". Both spellings name the same type, whichever one is listed.
  describe("treats .jpg and .jpeg as the same type (#2708)", () => {
    const mimeList = ["application/pdf", "image/jpeg", "image/png"];

    it.each([
      ["photo.jpg", ""],
      ["photo.jpg", "application/octet-stream"],
      ["photo.JPG", undefined],
      ["photo.jpeg", ""],
    ])("accepts %s (type %j) under image/jpeg", (name, type) => {
      expect(
        fileTypesRunner([file(name, 100, type)], cfg(mimeList)),
      ).toBeNull();
    });

    it.each([[".jpg"], ["jpg"], [".jpeg"], ["jpeg"]])(
      "accepts both spellings when the list has %s",
      (entry) => {
        for (const name of ["photo.jpg", "photo.jpeg"]) {
          expect(
            fileTypesRunner([file(name, 100, "")], cfg([entry])),
            name,
          ).toBeNull();
        }
      },
    );

    it("still refuses a .jpg when no JPEG type is listed", () => {
      expect(
        fileTypesRunner([file("photo.jpg", 100, "")], cfg(["application/pdf"])),
      ).toBe("Allowed file types: application/pdf");
    });
  });
});

describe("itemMaxSizeRunner", () => {
  it("passes when all files are within size limit", () => {
    expect(
      itemMaxSizeRunner(
        [file("a.pdf", 500), file("b.pdf", 1000)],
        cfg(1000),
        {},
      ),
    ).toBeNull();
  });

  it("fails when any file exceeds size limit", () => {
    expect(
      itemMaxSizeRunner(
        [file("a.pdf", 500), file("b.pdf", 1001)],
        cfg(1000),
        {},
      ),
    ).toBe("Each file must be at most 1000 bytes");
  });

  it("passes for empty file list", () => {
    expect(itemMaxSizeRunner([], cfg(100), {})).toBeNull();
  });

  it("uses custom error", () => {
    expect(
      itemMaxSizeRunner([file("a.pdf", 9999)], cfg(100, "File too big"), {}),
    ).toBe("File too big");
  });

  it.each(MALFORMED_ENTRIES)("fails a malformed entry %j", (entry) => {
    expect(itemMaxSizeRunner([entry], cfg(100), {})).toBe(
      "Each file must be at most 100 bytes",
    );
  });
});

describe("maxSizeRunner", () => {
  it("passes when total size is within limit", () => {
    expect(
      maxSizeRunner([file("a.pdf", 400), file("b.pdf", 600)], cfg(1000), {}),
    ).toBeNull();
  });

  it("fails when total size exceeds limit", () => {
    expect(
      maxSizeRunner([file("a.pdf", 600), file("b.pdf", 500)], cfg(1000), {}),
    ).toBe("Total file size must be at most 1000 bytes");
  });

  it("passes for empty file list", () => {
    expect(maxSizeRunner([], cfg(1000), {})).toBeNull();
  });

  it("uses custom error", () => {
    expect(
      maxSizeRunner([file("a.pdf", 9999)], cfg(100, "Too large total"), {}),
    ).toBe("Too large total");
  });

  it.each(MALFORMED_ENTRIES)("fails a malformed entry %j", (entry) => {
    expect(maxSizeRunner([entry], cfg(1000), {})).toBe(
      "Total file size must be at most 1000 bytes",
    );
  });
});
