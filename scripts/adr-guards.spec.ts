import { checkAdrs, findStatus, parseAdr, renderIndex } from "./adr-guards";

describe("findStatus", () => {
  it("reads a bold status line", () => {
    expect(
      findStatus("# 0001 — X\n\n**Date:** 2026-05-20\n**Status:** Accepted\n"),
    ).toBe("Accepted");
  });

  it("reads a plain status line", () => {
    expect(findStatus("# 0120 — X\n\nStatus: Deprecated (2026-11-10)\n")).toBe(
      "Deprecated (2026-11-10)",
    );
  });

  it("reads the line under a ## Status heading", () => {
    expect(
      findStatus(
        "# 0065 — X\n\n## Status\n\nAccepted (2026-06-04)\n\n## Context\n",
      ),
    ).toBe("Accepted (2026-06-04)");
  });

  it("ignores a status line inside a later section", () => {
    expect(
      findStatus("# 0086 — X\n\n## Context\n\n**Status:** Accepted\n"),
    ).toBeUndefined();
  });

  it("returns undefined when there is no status", () => {
    expect(findStatus("# 0086 — X\n\nSome text.\n")).toBeUndefined();
  });
});

describe("parseAdr", () => {
  it("parses number, title and status kind", () => {
    expect(
      parseAdr(
        "0006-pnpm.md",
        "# 0006 — pnpm uses hoisted linker\n\n**Status:** Superseded by [ADR 0122](x.md)\n",
      ),
    ).toEqual({
      file: "0006-pnpm.md",
      number: "0006",
      title: "pnpm uses hoisted linker",
      status: "Superseded by [ADR 0122](x.md)",
      kind: "Superseded",
    });
  });

  it("strips the `0136.` title prefix style", () => {
    const adr = parseAdr(
      "0136-x.md",
      "# 0136. ADR numbers are unique\n\n**Status:** Accepted\n",
    );
    expect(typeof adr !== "string" && adr.title).toBe("ADR numbers are unique");
  });

  it("refuses an ADR with no status", () => {
    expect(parseAdr("0086-x.md", "# 0086 — X\n\n## Context\n")).toMatch(
      /no status line/,
    );
  });

  it("refuses an unknown status word", () => {
    expect(parseAdr("0001-x.md", "# 0001 — X\n\n**Status:** Maybe\n")).toMatch(
      /must start with one of/,
    );
  });

  it("refuses a badly named file", () => {
    expect(parseAdr("adr-one.md", "# X\n\n**Status:** Accepted\n")).toMatch(
      /file name/,
    );
  });
});

describe("renderIndex", () => {
  it("escapes backslashes before pipes, so a title cannot split its cell", () => {
    const index = renderIndex([
      {
        file: "0001-a.md",
        number: "0001",
        title: "a \\| b",
        status: "Accepted",
        kind: "Accepted",
      },
    ]);
    expect(index).toContain("| [0001](0001-a.md) | a \\\\\\| b |");
  });

  it("groups by status, sorts by number and shows what supersedes", () => {
    const index = renderIndex([
      {
        file: "0002-b.md",
        number: "0002",
        title: "B",
        status: "Accepted",
        kind: "Accepted",
      },
      {
        file: "0001-a.md",
        number: "0001",
        title: "A | pipe",
        status: "Superseded by [0002](0002-b.md)",
        kind: "Superseded",
      },
    ]);
    expect(index).toContain(
      "## Accepted\n\n| ADR | Decision |\n| --- | --- |\n| [0002](0002-b.md) | B |",
    );
    expect(index).toContain("| [0001](0001-a.md) | A \\| pipe | 0002 |");
    expect(index.indexOf("## Accepted")).toBeLessThan(
      index.indexOf("## Superseded"),
    );
    expect(index).not.toContain("## Deprecated");
  });

  it("shows the link text when another ADR series supersedes", () => {
    const index = renderIndex([
      {
        file: "0123-a.md",
        number: "0123",
        title: "A",
        status: "Superseded by [editor_v2 ADR 0007](../x.md) (2026-11-30)",
        kind: "Superseded",
      },
    ]);
    expect(index).toContain("| [0123](0123-a.md) | A | editor_v2 ADR 0007 |");
  });
});

describe("checkAdrs", () => {
  const files = [
    { name: "0001-a.md", text: "# 0001 — A\n\n**Status:** Accepted\n" },
  ];

  it("accepts a README that matches the index", () => {
    const { index } = checkAdrs(files);
    expect(checkAdrs(files, index).errors).toEqual([]);
  });

  it("refuses a README that is out of date", () => {
    const { index } = checkAdrs(files);
    expect(checkAdrs(files, index + "edited by hand\n").errors).toEqual([
      expect.stringMatching(/README.md is out of date/),
    ]);
  });

  it("refuses a missing README", () => {
    expect(checkAdrs(files, "").errors).toEqual([
      expect.stringMatching(/README.md is out of date/),
    ]);
  });

  it("refuses an empty file list, because the guard inspected nothing", () => {
    expect(checkAdrs([], "").errors).toEqual([
      expect.stringMatching(/inspected nothing/),
    ]);
  });

  it("reports a bad ADR", () => {
    expect(
      checkAdrs([{ name: "0002-b.md", text: "# 0002 — B\n" }], "").errors,
    ).toEqual([expect.stringMatching(/0002-b.md: no status line/)]);
  });
});
