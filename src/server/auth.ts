import { createHmac, timingSafeEqual } from 'node:crypto';
import type { Context, MiddlewareHandler } from 'hono';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';

export const COOKIE = 'pw_auth';
/** The owner's cookie (§4.5), issued beside the session cookie for OWNER_PASSCODE. */
export const OWNER_COOKIE = 'pw_owner';
const MAX_AGE_S = 30 * 24 * 3600;

export interface AuthConfig {
  passcode: string;
  /** The owner's passcode (OWNER_PASSCODE); empty or the same as the shared one means nobody is owner. */
  ownerPasscode?: string;
  secret: string;
  secure: boolean;
}

function sign(secret: string, payload: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

function safeEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

export function issueCookie(c: Context, cfg: AuthConfig): void {
  const payload = `${Date.now()}`;
  setCookie(c, COOKIE, `${payload}.${sign(cfg.secret, payload)}`, {
    httpOnly: true,
    sameSite: 'Lax',
    secure: cfg.secure,
    path: '/',
    maxAge: MAX_AGE_S,
  });
}

export function isAuthed(c: Context, cfg: AuthConfig): boolean {
  if (!cfg.passcode) return true;
  const raw = getCookie(c, COOKIE);
  if (!raw) return false;
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return false;
  const payload = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!safeEqual(sig, sign(cfg.secret, payload))) return false;
  const issued = Number(payload);
  return Number.isFinite(issued) && Date.now() - issued < MAX_AGE_S * 1000;
}

export function checkPasscode(given: string, cfg: AuthConfig): boolean {
  return !!cfg.passcode && safeEqual(given.trim(), cfg.passcode);
}

export function requireAuth(cfg: AuthConfig): MiddlewareHandler {
  return async (c, next) => {
    if (!isAuthed(c, cfg)) return c.json({ error: 'passcode required' }, 401);
    await next();
  };
}

/* ----- the owner (§4.5) ----- */

/** Whether an owner passcode is set (one equal to the shared passcode would make every player the owner: off). */
export function ownerEnabled(cfg: AuthConfig): boolean {
  return !!cfg.ownerPasscode && cfg.ownerPasscode !== cfg.passcode;
}

/** The owner cookie's key: the secret and the owner passcode, so changing the passcode ends every owner cookie. */
const ownerKey = (cfg: AuthConfig) => `${cfg.secret}|owner|${cfg.ownerPasscode ?? ''}`;

export function checkOwnerPasscode(given: string, cfg: AuthConfig): boolean {
  return ownerEnabled(cfg) && safeEqual(given.trim(), cfg.ownerPasscode!);
}

export function issueOwnerCookie(c: Context, cfg: AuthConfig): void {
  const payload = `owner:${Date.now()}`;
  setCookie(c, OWNER_COOKIE, `${payload}.${sign(ownerKey(cfg), payload)}`, { httpOnly: true, sameSite: 'Lax', secure: cfg.secure, path: '/', maxAge: MAX_AGE_S });
}

export function clearOwnerCookie(c: Context): void {
  deleteCookie(c, OWNER_COOKIE, { path: '/' });
}

/** Whether the request carries a valid owner cookie (never with no owner passcode set). */
export function isOwner(c: Context, cfg: AuthConfig): boolean {
  if (!ownerEnabled(cfg)) return false;
  const raw = getCookie(c, OWNER_COOKIE);
  if (!raw) return false;
  const dot = raw.lastIndexOf('.');
  if (dot < 0) return false;
  const payload = raw.slice(0, dot);
  if (!payload.startsWith('owner:') || !safeEqual(raw.slice(dot + 1), sign(ownerKey(cfg), payload))) return false;
  const issued = Number(payload.slice(6));
  return Number.isFinite(issued) && Date.now() - issued < MAX_AGE_S * 1000;
}

export function requireOwner(cfg: AuthConfig): MiddlewareHandler {
  return async (c, next) => {
    if (!isOwner(c, cfg)) return c.json({ error: 'owner only' }, 403);
    await next();
  };
}
