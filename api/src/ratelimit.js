// Small in-memory rate limiter: `limit` requests per `windowMs` per client key.
// Fine for a single-instance demo. Use a shared store if you run several instances.
export function createRateLimiter({ limit = 20, windowMs = 60_000, now = () => Date.now() } = {}) {
  const hits = new Map();

  const middleware = (req, res, next) => {
    const key = req.ip || 'unknown';
    const t = now();
    const recent = (hits.get(key) || []).filter((ts) => t - ts < windowMs);
    if (recent.length >= limit) {
      const retryAfter = Math.ceil((windowMs - (t - recent[0])) / 1000);
      res.set('Retry-After', String(retryAfter));
      return res.status(429).json({ error: 'Too many requests. Please wait a moment.' });
    }
    recent.push(t);
    hits.set(key, recent);
    next();
  };

  // Clear stale entries so the map cannot grow forever.
  middleware.sweep = () => {
    const t = now();
    for (const [key, list] of hits) {
      const fresh = list.filter((ts) => t - ts < windowMs);
      if (fresh.length) hits.set(key, fresh);
      else hits.delete(key);
    }
  };

  return middleware;
}
