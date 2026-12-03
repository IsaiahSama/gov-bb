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

  const resp = (o: Record<string, unknown>) => ({
    month: "2026-11",
    service: "form-a",
    ease: "very-easy",
    clarity: "clear",
    technicalProblem: "no",
    identity: null,
    ...o,
  });

  it("counts each combination of answers per month and service, so both answers of one response stay together", async () => {
    query.mockResolvedValueOnce([
      resp({}),
      resp({}),
      resp({ ease: "easy", clarity: "neither" }),
      resp({ month: "2026-12", technicalProblem: "yes" }),
    ]);
    const r = await service().surveyCounts("exit-survey");
    expect(query).toHaveBeenCalledWith(
      expect.stringContaining("fs.form_id = $1"),
      ["exit-survey"],
    );
    expect(r).toEqual({
      leftOutAsTests: 0,
      rows: [
        {
          month: "2026-11",
          service: "form-a",
          ease: "easy",
          clarity: "neither",
          technicalProblem: "no",
          responses: 1,
        },
        {
          month: "2026-11",
          service: "form-a",
          ease: "very-easy",
          clarity: "clear",
          technicalProblem: "no",
          responses: 2,
        },
        {
          month: "2026-12",
          service: "form-a",
          ease: "very-easy",
          clarity: "clear",
          technicalProblem: "yes",
          responses: 1,
        },
      ],
    });
  });

  it("passes on only known answers and form-id-shaped services, never anything typed", async () => {
    query.mockResolvedValueOnce([
      resp({
        ease: "VERY EASY",
        clarity: "<script>",
        technicalProblem: "maybe",
      }),
      resp({ service: "Jane Doe's form" }),
      resp({ service: null }),
    ]);
    const r = await service().surveyCounts("exit-survey");
    expect(r.rows).toEqual([
      {
        month: "2026-11",
        service: "form-a",
        ease: null,
        clarity: null,
        technicalProblem: null,
        responses: 1,
      },
      {
        month: "2026-11",
        service: null,
        ease: "very-easy",
        clarity: "clear",
        technicalProblem: "no",
        responses: 2,
      },
    ]);
  });

  it("leaves out team tests and feedback about our e2e forms, counting them only", async () => {
    process.env.TEST_APPLICANT_EMAILS = "a.person@gmail.com";
    query.mockResolvedValueOnce([
      resp({ identity: { "you.email": "dev@govtech.bb" } }),
      resp({ identity: { "you.email": "a.person@gmail.com" } }),
      resp({ service: "e2e-j4-case-check" }),
      resp({}),
    ]);
    const r = await service().surveyCounts("exit-survey");
    expect(r.leftOutAsTests).toBe(3);
    expect(r.rows).toEqual([
      {
        month: "2026-11",
        service: "form-a",
        ease: "very-easy",
        clarity: "clear",
        technicalProblem: "no",
        responses: 1,
      },
    ]);
  });

  it("is part of the report, with the service's title", async () => {
    query
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([resp({})]);
    const r = await service().report();
    expect(r.survey).toEqual([
      {
        month: "2026-11",
        service: "form-a",
        ease: "very-easy",
        clarity: "clear",
        technicalProblem: "no",
        responses: 1,
      },
    ]);
    expect(r.surveyLeftOutAsTests).toBe(0);
    expect(r.services["form-a"]).toBe("Apply for A");
  });
});
