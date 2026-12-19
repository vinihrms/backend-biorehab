import type { Request, Response } from 'express';

export const DEFAULT_AUTH_COOKIE_NAME = 'biorehab_session';

export function isAuthCookieEnabled(): boolean {
  return process.env.AUTH_COOKIE_ENABLED === 'true';
}

export function getAuthCookieName(): string {
  return (process.env.AUTH_COOKIE_NAME || DEFAULT_AUTH_COOKIE_NAME).trim() || DEFAULT_AUTH_COOKIE_NAME;
}

export function getAuthCookieSameSite(): 'lax' | 'strict' | 'none' {
  const raw = (process.env.AUTH_COOKIE_SAMESITE || 'lax').trim().toLowerCase();
  if (raw === 'strict' || raw === 'none') {
    return raw;
  }
  return 'lax';
}

export function parseCookieHeader(cookieHeader: string | undefined): Record<string, string> {
  if (!cookieHeader) {
    return {};
  }

  const parsed: Record<string, string> = {};
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try {
      parsed[key] = decodeURIComponent(val);
    } catch {
      parsed[key] = val;
    }
  }
  return parsed;
}

export function extractAuthCookieToken(req: Request): string | null {
  const cookies = parseCookieHeader(req.headers.cookie);
  const token = cookies[getAuthCookieName()];
  return token && token.trim() !== '' ? token.trim() : null;
}

export function setAuthCookie(res: Response, token: string, maxAgeMs: number): void {
  if (!isAuthCookieEnabled()) {
    return;
  }

  const sameSite = getAuthCookieSameSite();
  const isProd = process.env.NODE_ENV === 'production';
  const secure = isProd || sameSite === 'none';

  res.cookie(getAuthCookieName(), token, {
    httpOnly: true,
    secure,
    sameSite,
    path: '/api',
    maxAge: maxAgeMs,
  });
}

export function clearAuthCookie(res: Response): void {
  if (!isAuthCookieEnabled()) {
    return;
  }

  const sameSite = getAuthCookieSameSite();
  const isProd = process.env.NODE_ENV === 'production';
  const secure = isProd || sameSite === 'none';

  res.clearCookie(getAuthCookieName(), {
    httpOnly: true,
    secure,
    sameSite,
    path: '/api',
  });
}

export function parseDurationToMs(raw: string | undefined, fallbackMs = 8 * 60 * 60 * 1000): number {
  if (!raw || !raw.trim()) {
    return fallbackMs;
  }
  const trimmed = raw.trim().toLowerCase();
  const match = /^(\d+)(s|m|h|d)?$/.exec(trimmed);
  if (!match) {
    return fallbackMs;
  }
  const amount = Number(match[1]);
  const unit = match[2] ?? 's';
  if (!Number.isFinite(amount) || amount <= 0) {
    return fallbackMs;
  }

  switch (unit) {
    case 's':
      return amount * 1000;
    case 'm':
      return amount * 60 * 1000;
    case 'h':
      return amount * 60 * 60 * 1000;
    case 'd':
      return amount * 24 * 60 * 60 * 1000;
    default:
      return fallbackMs;
  }
}
