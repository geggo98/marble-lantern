// Hand-written JS twin of Signal.java, same behaviour. Baseline for size, cold start and CPU.
const OWNER = new Map(), HELD = new Map(), BUCKET = new Map();
const CAP = 20, REFILL = 5 / 1000;
function parse(s) {
  const i0 = s.indexOf('"tokens"');
  if (i0 < 0 || !s.includes('"sub"')) throw new Error("shape");
  let i = s.indexOf("[", i0); if (i < 0) throw new Error("array");
  const out = []; i++;
  for (;;) {
    while (i < s.length && (s[i] === "," || s[i] === " ")) i++;
    if (i >= s.length) throw new Error("unterminated");
    if (s[i] === "]") return out;
    if (s[i] !== '"') throw new Error("string");
    const e = s.indexOf('"', i + 1); if (e < 0) throw new Error("string end");
    const len = e - i - 1;
    if (len !== 32 && len !== 64) throw new Error("token length");
    if (out.length >= 200) throw new Error("too many");
    out.push(s.substring(i + 1, e)); i = e + 1;
  }
}
export function handle(conn, json, now) {
  let b = BUCKET.get(conn); if (!b) BUCKET.set(conn, b = [CAP, now]);
  b[0] = Math.min(CAP, b[0] + (now - b[1]) * REFILL); b[1] = now;
  if (b[0] < 1) return "error rate";
  b[0] -= 1;
  let tokens;
  try { tokens = parse(json); } catch { return "error parse"; }
  const old = HELD.get(conn); HELD.set(conn, tokens);
  if (old) for (const t of old) if (OWNER.get(t) === conn) OWNER.delete(t);
  let online = 0;
  for (const t of tokens) { const o = OWNER.get(t); if (o !== undefined && o !== conn) online++; OWNER.set(t, conn); }
  return "ok " + tokens.length + " " + online;
}
export function disconnect(conn) {
  const old = HELD.get(conn); HELD.delete(conn);
  if (old) for (const t of old) if (OWNER.get(t) === conn) OWNER.delete(t);
  BUCKET.delete(conn);
}
