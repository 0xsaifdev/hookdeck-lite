const delays = [30, 120, 600, 1800, 7200, 21600, 43200]

export function retryDelay(attempt: number, retryAfter?: string, now = Date.now()) {
  const seconds = delays[Math.min(attempt, delays.length) - 1]!
  const backoff = Math.round(seconds * 1000 * (0.8 + Math.random() * 0.4))
  if (!retryAfter) return backoff
  const wait = /^\d+$/.test(retryAfter) ? Number(retryAfter) * 1000 : Date.parse(retryAfter) - now
  // Bound untrusted receiver input to one day.
  return Number.isFinite(wait) ? Math.max(backoff, Math.min(wait, 86400000)) : backoff
}
