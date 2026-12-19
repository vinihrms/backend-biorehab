import crypto from 'node:crypto';

type AttemptRecord = {
  failures: number;
  windowStartMs: number;
  lockedUntilMs: number | null;
  lastSeenMs: number;
};

const MAX_TRACKED_KEYS = 10_000;

function parsePositiveInt(raw: string | undefined, fallback: number): number {
  const parsed = Number(raw);
  return Number.isInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getLoginThrottleConfig() {
  const maxAttempts = parsePositiveInt(process.env.LOGIN_MAX_ATTEMPTS, 5);
  const windowMs = parsePositiveInt(process.env.LOGIN_WINDOW_MINUTES, 15) * 60 * 1000;
  const lockoutMs = parsePositiveInt(process.env.LOGIN_LOCKOUT_MINUTES, 15) * 60 * 1000;
  return { maxAttempts, windowMs, lockoutMs };
}

function hashAccountKey(normalizedEmail: string): string {
  const salt = process.env.AUDIT_IP_SALT || process.env.JWT_SECRET || 'biorehab-login-throttle';
  return crypto.createHmac('sha256', salt).update(normalizedEmail, 'utf8').digest('hex');
}

class LoginThrottle {
  private attempts = new Map<string, AttemptRecord>();

  private pruneExpired(nowMs: number, windowMs: number) {
    if (this.attempts.size < MAX_TRACKED_KEYS) {
      return;
    }

    for (const [key, record] of this.attempts.entries()) {
      const lockExpired = record.lockedUntilMs === null || record.lockedUntilMs <= nowMs;
      const windowExpired = nowMs - record.windowStartMs > windowMs;
      if (lockExpired && windowExpired) {
        this.attempts.delete(key);
      }
    }

    while (this.attempts.size >= MAX_TRACKED_KEYS) {
      const oldestKey = this.attempts.keys().next().value;
      if (oldestKey === undefined) break;
      this.attempts.delete(oldestKey);
    }
  }

  checkLock(email: string, nowMs = Date.now()): { locked: boolean; retryAfterSeconds: number } {
    const normalized = email.trim().toLowerCase();
    const key = hashAccountKey(normalized);
    const record = this.attempts.get(key);
    if (!record) {
      return { locked: false, retryAfterSeconds: 0 };
    }

    if (record.lockedUntilMs !== null) {
      if (record.lockedUntilMs > nowMs) {
        return {
          locked: true,
          retryAfterSeconds: Math.max(1, Math.ceil((record.lockedUntilMs - nowMs) / 1000)),
        };
      }
      this.attempts.delete(key);
    }

    return { locked: false, retryAfterSeconds: 0 };
  }

  recordFailure(email: string, nowMs = Date.now()): { locked: boolean; retryAfterSeconds: number } {
    const { maxAttempts, windowMs, lockoutMs } = getLoginThrottleConfig();
    this.pruneExpired(nowMs, windowMs);

    const normalized = email.trim().toLowerCase();
    const key = hashAccountKey(normalized);
    const existing = this.attempts.get(key);

    let failures = 1;
    let windowStartMs = nowMs;

    if (existing && nowMs - existing.windowStartMs <= windowMs) {
      failures = existing.failures + 1;
      windowStartMs = existing.windowStartMs;
    }

    const lockedUntilMs = failures >= maxAttempts ? nowMs + lockoutMs : null;

    this.attempts.set(key, {
      failures,
      windowStartMs,
      lockedUntilMs,
      lastSeenMs: nowMs,
    });

    if (lockedUntilMs !== null) {
      return {
        locked: true,
        retryAfterSeconds: Math.max(1, Math.ceil((lockedUntilMs - nowMs) / 1000)),
      };
    }

    return { locked: false, retryAfterSeconds: 0 };
  }

  clear(email: string): void {
    const normalized = email.trim().toLowerCase();
    const key = hashAccountKey(normalized);
    this.attempts.delete(key);
  }

  resetAllForTests(): void {
    this.attempts.clear();
  }
}

export const loginThrottle = new LoginThrottle();
