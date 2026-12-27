/* Flood control, held in memory and counted per hour. Right for one server;
   more than one instance would need the count in the database. */
const HOUR = 3600_000;

export function makeLimiter(now = Date.now) {
  let hits = new Map(), started = now();
  return (key, max) => {
    if (now() - started > HOUR) { hits = new Map(); started = now(); }
    const n = (hits.get(key) || 0) + 1;
    hits.set(key, n);
    return n <= max;
  };
}
