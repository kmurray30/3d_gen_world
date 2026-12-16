/**
 * Who the owner is (design §4.5): a request carrying the owner cookie, issued for `OWNER_PASSCODE`. The real check
 * lives with the votes and auth work; until it is wired in with `setOwnerCheck`, nobody is the owner, so the owner
 * routes (POST /api/admin/fill...) answer 403 to everyone.
 */
import type { Context, MiddlewareHandler } from 'hono';

let check: (c: Context) => boolean = () => false;

/** Whether the request comes from the owner. */
export function isOwner(c: Context): boolean {
  return check(c);
}

/** Install the owner check (the auth module's, at start; a test's stand-in). */
export function setOwnerCheck(fn: (c: Context) => boolean): void {
  check = fn;
}

/** Answer 403 unless the request comes from the owner. */
export function requireOwner(): MiddlewareHandler {
  return async (c, next) => {
    if (!isOwner(c)) return c.json({ error: 'owner only' }, 403);
    await next();
  };
}
