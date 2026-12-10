const re = /^(?!\/\/)[\w\-.~%/?&=+]*$/;
const dot = process.env.FIX ? /(^|\/)(\.|%2e){1,2}(\/|\?|$)/i : /(^|\/)(\.|%2e){1,2}(\/|$)/i;
const ok = (p) => re.test(p) && !dot.test(p);
const bases = ["https://hooks.example.com/api/forms/", "https://hooks.example.com/api/forms", "https://hooks.example.com"];
const v1join = (p, base) => { const path = p.replace(/^\/+/, ""); const b = base.endsWith("/") ? base : base + "/"; return path ? new URL(path, b).toString() : base; };
const raw = (p, base) => new URL(p, base.endsWith("/") ? base : base + "/").toString();
const chars = [".", "/", "%", "2", "e", "E", "?", "a", "F", "&", "=", "-", "~", "+", "#", "\\", ":", "@"];
let tried = 0, accepted = 0; const bad = { v1: [], raw: [] };
function check(p) {
  tried++; if (!ok(p)) return; accepted++;
  for (const b of bases) {
    const prefix = new URL(b.endsWith("/") ? b : b + "/");
    for (const [name, f] of [["v1", v1join], ["raw", raw]]) {
      const u = new URL(f(p, b));
      if (u.host !== prefix.host || u.protocol !== prefix.protocol || !u.pathname.startsWith(prefix.pathname)) bad[name].push(`${JSON.stringify(p)} @ ${b} -> ${u}`);
    }
  }
}
function gen(prefix, n) { if (prefix.length) check(prefix); if (n === 0) return; for (const c of chars) gen(prefix + c, n - 1); }
gen("", 5);
const t = ["..?x=1", "a/..?x", "%2e%2e?x", ".?x", "a/.?x", "..%2F..%2Fadmin", "/admin", "/api/v1.2/cases..json", "v2/cases?tenant=nhc", ".well-known/x", "...", "a/.../b", "./x", "x/.", "cases?redirect=../x", "%2e%2e%2fadmin"];
console.log(JSON.stringify({ tried, accepted, v1Escapes: bad.v1.length, rawEscapes: bad.raw.length, v1Sample: bad.v1.slice(0, 6), rawSample: bad.raw.filter(s => !s.startsWith('"/')).slice(0, 6), rawLeadingSlashOnly: bad.raw.every(s => s.startsWith('"/')) }, null, 1));
for (const p of t) console.log(ok(p) ? "ACCEPT" : "reject", JSON.stringify(p), "| v1:", v1join(p, bases[0]), "| raw:", raw(p, bases[0]));
const hostChanges = [...bad.v1, ...bad.raw].filter((s) => !s.split(" -> ")[1].startsWith("https://hooks.example.com/"));
const v1NotQuery = bad.v1.filter((s) => !/(\.|%2e){1,2}\?/i.test(s.split(" @ ")[0]));
const rawNotSlashOrQuery = bad.raw.filter((s) => !s.startsWith('"/') && !/(\.|%2e){1,2}\?/i.test(s.split(" @ ")[0]));
console.log("v1NotQuery sample", JSON.stringify(v1NotQuery.slice(0,3)));
console.log("FIX=" + (process.env.FIX || ""), JSON.stringify({ hostChanges: hostChanges.length, v1NotQuery: v1NotQuery.length, rawNotSlashOrQuery: rawNotSlashOrQuery.length }));
