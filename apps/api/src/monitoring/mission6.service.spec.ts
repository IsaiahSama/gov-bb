import { Mission6Service } from "./mission6.service";

const query = vi.fn();
const findAll = vi.fn();

const service = () =>
  new Mission6Service({ query } as never, { findAll } as never);

const citizen = { "you.email": "a.person@gmail.com" };
const team = { "you.email": "dev@govtech.bb" };

describe("Mission6Service.report", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TEST_APPLICANT_EMAILS;
    findAll.mockResolvedValue([{ formId: "form-a", title: "Apply for A" }]);
    // Applications, payments, then survey responses: a test that sets only
    // the first two gets no survey responses.
    query.mockResolvedValue([]);
  });

  it("counts applications and payments by service and month, tests left out", async () => {
    query
      .mockResolvedValueOnce([
        { formId: "form-a", month: "2026-10", identity: citizen },
        { formId: "form-a", month: "2026-10", identity: citizen },
        { formId: "form-a", month: "2026-10", identity: team },
        { formId: "form-a", month: "2026-11", identity: null },
      ])
      .mockResolvedValueOnce([
        {
          formId: "form-a",
          month: "2026-10",
          amount: "10.10",
          identity: citizen,
        },
        {
          formId: "form-a",
          month: "2026-10",
          amount: "20.20",
          identity: citizen,
        },
        { formId: "form-a", month: "2026-10", amount: "99.00", identity: team },
      ]);

    const r = await service().report();

    expect(r.applications).toEqual([
      {
        formId: "form-a",
        month: "2026-10",
        applications: 2,
        leftOutAsTests: 1,
      },
      {
        formId: "form-a",
        month: "2026-11",
        applications: 1,
        leftOutAsTests: 0,
      },
    ]);
    expect(r.payments).toEqual([
      {
        formId: "form-a",
        month: "2026-10",
        payments: 2,
        amountBbd: 30.3,
        leftOutAsTests: 1,
      },
    ]);
    expect(r.services).toEqual({ "form-a": "Apply for A" });
  });

  it("applies the named inboxes from TEST_APPLICANT_EMAILS", async () => {
    process.env.TEST_APPLICANT_EMAILS = "A.Person@gmail.com";
    query
      .mockResolvedValueOnce([
        { formId: "form-a", month: "2026-10", identity: citizen },
      ])
      .mockResolvedValueOnce([]);

    const r = await service().report();

    expect(r.applications[0]).toMatchObject({
      applications: 0,
      leftOutAsTests: 1,
    });
  });

  it("falls back to the form id for a form with no definition (retired)", async () => {
    query
      .mockResolvedValueOnce([
        { formId: "retired-form", month: "2026-07", identity: citizen },
      ])
      .mockResolvedValueOnce([]);

    const r = await service().report();

    expect(r.services).toEqual({ "retired-form": "retired-form" });
  });
});

describe("Mission6Service.surveyCounts (satisfaction, 6.6 and 6.8)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.TEST_APPLICANT_EMAILS;
    findAll.mockResolvedValue([{ formId: "form-a", title: "Apply for A" }]);
    query.mockResolvedValue([]);
  });

  const ours = new Set(["form-a"]);
  const resp = (o: Record<string, unknown>) => ({
    month: "2026-11",
    service: "form-a",
    ease: "very-easy",
    clarity: "clear",
    technicalProblem: "no",
    ...o,
  });
  const row = (o: Record<string, unknown>) => ({
    month: "2026-11",
    service: "form-a",
    ease: "very-easy",
    clarity: "clear",
    technicalProblem: "no",
    responses: 1,
    ...o,
  });

  it("counts each combination of answers per month and service, so both answers of one response stay together", async () => {
    query.mockResolvedValueOnce([
      resp({}),
      resp({}),
      resp({ ease: "easy", clarity: "neither" }),
      resp({ month: "2026-12", technicalProblem: "yes" }),
    ]);
    const r = await service().surveyCounts("exit-survey", ours);
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("fs.form_id = $1"),
      ["exit-survey"],
    );
    expect(r).toEqual({
      leftOutAsE2e: 0,
      rows: [
        row({ ease: "easy", clarity: "neither" }),
        row({ responses: 2 }),
        row({ month: "2026-12", technicalProblem: "yes" }),
      ],
    });
  });

  it("reads no identity answers: the survey asks for none", async () => {
    await service().surveyCounts("exit-survey", ours);
    expect(query.mock.calls[0][0]).not.toMatch(/identity|email|name/i);
  });

  it("passes on only our own forms and known answers, never anything a citizen put in the link", async () => {
    query.mockResolvedValueOnce([
      resp({
        ease: "VERY EASY",
        clarity: "<script>",
        technicalProblem: "maybe",
      }),
      resp({ service: "Jane Doe's form" }),
      resp({ service: "jane-doe-2468123456" }), // shaped like a form id, but not one of ours
      resp({ service: null }),
    ]);
    const r = await service().surveyCounts("exit-survey", ours);
    expect(r.rows).toEqual([
      row({ ease: null, clarity: null, technicalProblem: null }),
      row({ service: null, responses: 3 }),
    ]);
  });

  it("leaves out feedback about our e2e- forms, even ones we don't list, and only those", async () => {
    query.mockResolvedValueOnce([
      resp({ service: "e2e-j4-case-check" }),
      resp({ service: "e2e-unlisted" }),
      resp({ service: "e2efoo" }), // not an e2e- form: kept, as no service (not one of ours)
      resp({}),
    ]);
    const r = await service().surveyCounts("exit-survey", ours);
    expect(r.leftOutAsE2e).toBe(2);
    expect(r.rows).toEqual([row({}), row({ service: null })]);
  });

  it("is part of the report: our forms are the listed ones plus any with applications, and nothing else gets a title", async () => {
    query
      .mockResolvedValueOnce([
        { formId: "retired-form", month: "2026-06", identity: null },
      ])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([
        resp({}),
        resp({ service: "retired-form" }),
        resp({ service: "jane-doe" }),
      ]);
    const r = await service().report();
    expect(r.survey).toEqual([
      row({}),
      row({ service: "retired-form" }),
      row({ service: null }),
    ]);
    expect(r.surveyLeftOutAsE2e).toBe(0);
    expect(r.services["form-a"]).toBe("Apply for A");
    expect(r.services).not.toHaveProperty("jane-doe");
  });
});
