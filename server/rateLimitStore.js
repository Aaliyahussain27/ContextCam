const crypto = require('crypto');

const INCREMENT_SCRIPT = `
  local count = redis.call('INCR', KEYS[1])
  if count == 1 then
    redis.call('PEXPIRE', KEYS[1], ARGV[1])
  end
  return { count, redis.call('PTTL', KEYS[1]) }
`;

function createMemoryRateLimitStore() {
  const windows = new Map();
  const cleanupTimer = setInterval(() => {
    const now = Date.now();
    for (const [key, entry] of windows) {
      if (entry.resetAt <= now) windows.delete(key);
    }
  }, 60000);
  cleanupTimer.unref();

  return {
    async increment(key, windowMs) {
      const now = Date.now();
      const current = windows.get(key);
      const entry = current && current.resetAt > now
        ? current
        : { count: 0, resetAt: now + windowMs };

      entry.count += 1;
      windows.set(key, entry);
      return { count: entry.count, resetAt: entry.resetAt };
    },
    close() {
      clearInterval(cleanupTimer);
    },
  };
}

function createUpstashRateLimitStore({ url, token }) {
  const endpoint = new URL(url);
  if (endpoint.protocol !== 'https:') {
    throw new Error('REDIS_REST_URL must use HTTPS');
  }

  return {
    async increment(key, windowMs) {
      const redisKey = `contextcam:${crypto.createHash('sha256').update(key).digest('hex')}`;
      const response = await fetch(endpoint, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${token}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(['EVAL', INCREMENT_SCRIPT, '1', redisKey, String(windowMs)]),
      });

      const payload = await response.json().catch(() => null);
      if (!response.ok || payload?.error) {
        throw new Error(`Upstash rate-limit request failed (${response.status})`);
      }

      const [count, ttl] = payload?.result || [];
      if (!Number.isFinite(Number(count)) || !Number.isFinite(Number(ttl))) {
        throw new Error('Upstash returned an invalid rate-limit response');
      }

      return {
        count: Number(count),
        resetAt: Date.now() + Math.max(0, Number(ttl)),
      };
    },
  };
}

module.exports = {
  createMemoryRateLimitStore,
  createUpstashRateLimitStore,
};
