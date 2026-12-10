import { createRequire } from "node:module";
const require = createRequire(process.argv[2] + "/");
const { DateTime } = require("luxon");
const Z = "America/Barbados";
// PR's addMonths: clamp to month end
const addMonths = (y, m, d, n) => {
  const t = (m - 1) + n; const ny = y + Math.floor(t / 12); const nm = ((t % 12) + 12) % 12 + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return [ny, nm, Math.min(d, last)];
};
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
const prCount = (s, e, k) => { // largest n with addMonths(s, n*k) <= e
  let n = (e[0] - s[0]) * 12 / k + 2 | 0; n = Math.ceil(((e[0] - s[0]) * 12 + e[1] - s[1]) / k) + 2;
  while (cmp(addMonths(...s, n * k), e) > 0) n--;
  return n;
};
const days = (from, to) => { const out = []; let d = DateTime.fromISO(from, { zone: Z }); const end = DateTime.fromISO(to, { zone: Z }); while (d <= end) { out.push(d); d = d.plus({ days: 1 }); } return out; };
const starts = days("2000-01-01", "2001-12-31").filter(d => d.day >= 27 || d.day === 1 || d.day === 15);
const ends = days("1999-01-01", "2003-06-30");
const mism = { months: [], years: [] };
let n = 0;
for (const s of starts) for (const e of ends) {
  const sp = [s.year, s.month, s.day], ep = [e.year, e.month, e.day];
  const now = e.set({ hour: 12 }); // v1 measures to "now"
  for (const [unit, k] of [["months", 1], ["years", 12]]) {
    const v1 = Math.floor(now.diff(s, unit).as(unit));
    const pr = prCount(sp, ep, k);
    n++;
    if (v1 !== pr && mism[unit].length < 2000) mism[unit].push([s.toISODate(), e.toISODate(), v1, pr]);
  }
}
for (const u of ["months", "years"]) {
  const m = mism[u];
  const pos = m.filter(([s, e]) => e >= s), neg = m.filter(([s, e]) => e < s);
  console.log(u, "pairs", n / 2, "mismatches", m.length, "with end >= start", pos.length, "with end < start", neg.length);
  console.log("  sample pos", JSON.stringify(pos.slice(0, 4)));
  console.log("  sample neg", JSON.stringify(neg.slice(0, 4)));
}
// 29 Feb birthday
const b = DateTime.fromISO("2000-02-29", { zone: Z });
for (const e of ["2001-02-28", "2001-03-01", "2004-02-28", "2004-02-29"]) {
  const now = DateTime.fromISO(e, { zone: Z }).set({ hour: 12 });
  console.log("29Feb ->", e, "v1", Math.floor(now.diff(b, "years").as("years")), "pr", prCount([2000, 2, 29], e.split("-").map(Number), 12));
}
// daysUntil vs signed daysBetween(today, a)
let dm = 0;
for (const t of days("2000-01-01", "2000-12-31")) for (const a of days("1999-12-01", "2001-02-01").filter((_, i) => i % 7 === 0)) {
  const now = t.set({ hour: 15 });
  const v1 = Math.floor(a.startOf("day").diff(now.startOf("day"), "days").as("days"));
  const pr = Math.round((Date.UTC(a.year, a.month - 1, a.day) - Date.UTC(t.year, t.month - 1, t.day)) / 864e5);
  if (v1 !== pr) dm++;
}
console.log("daysUntil mismatches", dm);
