import {
  checkAdrs,
  checkRestoredScope,
  findStatus,
  parseAdr,
  renderIndex,
} from "./adr-guards";
import type { Adr } from "./adr-guards";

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

  it("reports a restored ADR left unscoped", () => {
    const text =
      "# 0003 — C\n\n**Status:** Accepted (restored 2026-11-30, scoped 2026-12-07). Previously: Deprecated (2026-11-10, #3120)\n";
    expect(checkAdrs([{ name: "0003-c.md", text }], "").errors).toContainEqual(
      expect.stringMatching(
        /0003-c.md: a restored ADR must carry exactly one scope.*found none/,
      ),
    );
  });
});

describe("checkRestoredScope", () => {
  const restored = (status: string): Adr => ({
    file: "0001-x.md",
    number: "0001",
    title: "X",
    status,
    kind: "Accepted",
  });

  const RESTORED = "Accepted (restored 2026-11-30, scoped 2026-12-07)";

  it("passes an ADR scoped to exactly one v1 target", () => {
    expect(
      checkRestoredScope(
        restored(
          `${RESTORED} for \`apps/form_builder\`, until it is retired (#3222). It is not guidance for editor_v2 (ADR 0136).`,
        ),
      ),
    ).toBeUndefined();
  });

  it("passes an ADR that applies to v2", () => {
    expect(
      checkRestoredScope(
        restored(
          `${RESTORED}. It applies to v2 work too, because it governs the recipe contract, which api_v2 stores and editor_v2 writes (ADR 0136).`,
        ),
      ),
    ).toBeUndefined();
  });

  it("distinguishes form_builder_api from form_builder (one scope, not two)", () => {
    // `apps/form_builder` is a prefix of `apps/form_builder_api`; the trailing
    // backtick in the marker keeps the _api line from also matching form_builder.
    expect(
      checkRestoredScope(
        restored(
          `${RESTORED} for \`apps/form_builder_api\`, until it is retired (#3222).`,
        ),
      ),
    ).toBeUndefined();
  });

  it("fails a restored ADR with no scope", () => {
    expect(checkRestoredScope(restored(`${RESTORED}.`))).toMatch(
      /exactly one scope.*found none/,
    );
  });

  it("fails a restored ADR carrying two scopes", () => {
    expect(
      checkRestoredScope(
        restored(
          `${RESTORED} for \`apps/form_builder\`, until it is retired (#3222); for landing's static markdown, until it is removed (#3220).`,
        ),
      ),
    ).toMatch(/found 2 \(form_builder, landing static markdown\)/);
  });

  it("ignores a non-restored ADR (the scope convention does not apply)", () => {
    expect(
      checkRestoredScope(restored("Accepted (2026-05-20)")),
    ).toBeUndefined();
  });
});
