import { createRequire } from "node:module";
const require = createRequire(process.argv[2] + "/");
const { DateTime } = require("luxon");
const Z = "America/Barbados";
const addMonths = (y, m, d, n) => { const t = (m - 1) + n; const ny = y + Math.floor(t / 12); const nm = ((t % 12) + 12) % 12 + 1; const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate(); return [ny, nm, Math.min(d, last)]; };
const cmp = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
// candidate: for end < start, -(smallest n >= 0 with addMonths(end, n*k) >= start)
const negCount = (s, e, k) => { let n = 0; while (cmp(addMonths(...e, n * k), s) < 0) n++; return -n; };
const days = (from, to) => { const out = []; let d = DateTime.fromISO(from, { zone: Z }); const end = DateTime.fromISO(to, { zone: Z }); while (d <= end) { out.push(d); d = d.plus({ days: 1 }); } return out; };
const starts = days("2000-01-01", "2001-12-31").filter(d => d.day >= 27 || d.day === 1 || d.day === 15);
const ends = days("1998-01-01", "2001-12-31");
let n = 0, bad = 0;
for (const s of starts) for (const e of ends) {
  if (e >= s) continue;
  for (const [unit, k] of [["months", 1], ["years", 12]]) {
    const v1 = Math.floor(e.set({ hour: 12 }).diff(s, unit).as(unit));
    const c = negCount([s.year, s.month, s.day], [e.year, e.month, e.day], k);
    n++; if (v1 !== c) { bad++; if (bad < 4) console.log(s.toISODate(), e.toISODate(), unit, v1, c); }
  }
}
console.log("negative pairs", n, "mismatches vs -(smallest n with addMonths(end,n)>=start)", bad);
