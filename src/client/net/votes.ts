/**
 * Votes on programs and generated models (design §4.5; the server's side is src/server/routes/votes.ts). Every
 * request carries this device's id in `X-Device`, which is how the server tells one voter from another; the owner
 * is told apart by a cookie instead (POST /api/auth with the owner's passcode).
 */

export type VoteTarget = 'program' | 'model';
export type Vote = 'up' | 'meh' | 'down';

export interface Tally {
  /** Crowd votes (the owner's is a veto, shown as pinned or retired). */
  n: number;
  up: number;
  meh: number;
  down: number;
  /** The 95% Wilson interval of their mean (up 1, meh 0.5, down 0). */
  lo: number;
  hi: number;
}

export interface VoteResult {
  ok: boolean;
  tally: Tally;
  pinned: boolean;
  retired: boolean;
  regenerating: boolean;
}

export interface VoteView {
  tally: Tally;
  /** This device's vote (the owner's, with the owner cookie). */
  mine: Vote | null;
  pinned: boolean;
  retired: boolean;
}

const KEY = 'pw_device';

/** This device's voter id: random hex kept in local storage (a fresh one each call where storage is off). */
export function deviceId(): string {
  try {
    const have = localStorage.getItem(KEY);
    if (have && /^[a-z0-9-]{16,64}$/.test(have)) return have;
    const id = randomHex(16);
    localStorage.setItem(KEY, id);
    return id;
  } catch {
    return randomHex(16);
  }
}

function randomHex(bytes: number): string {
  const b = new Uint8Array(bytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

const headers = (json = false): Record<string, string> => ({ 'X-Device': deviceId(), ...(json ? { 'content-type': 'application/json' } : {}) });

async function read<T>(r: Response, what: string): Promise<T> {
  if (!r.ok) {
    const body = (await r.json().catch(() => null)) as { error?: string } | null;
    throw new Error(`${what}: ${body?.error ?? r.status}`);
  }
  return (await r.json()) as T;
}

/** Vote on a program or model; one vote per device per hash, a second replaces the first. */
export async function vote(target: VoteTarget, hash: string, v: Vote): Promise<VoteResult> {
  const r = await fetch('/api/votes', { method: 'POST', headers: headers(true), body: JSON.stringify({ target, hash, vote: v }) });
  return read<VoteResult>(r, 'vote');
}

/** The tallies, this device's votes and the flags of some programs or models (unknown hashes are left out). */
export async function votesFor(target: VoteTarget, hashes: readonly string[]): Promise<Record<string, VoteView>> {
  if (!hashes.length) return {};
  const r = await fetch(`/api/votes?target=${target}&hashes=${hashes.map(encodeURIComponent).join(',')}`, { headers: headers() });
  return read<Record<string, VoteView>>(r, 'votes');
}

/** Whether this browser holds the owner cookie. */
export async function me(): Promise<{ owner: boolean }> {
  const r = await fetch('/api/me', { headers: headers() });
  return read<{ owner: boolean }>(r, 'me');
}

/** The owner's "regenerate": retire a program or model and queue a new one (403 for anyone else). */
export async function regenerate(target: VoteTarget, hash: string): Promise<{ ok: boolean; job: string | null }> {
  const r = await fetch(`/api/${target === 'program' ? 'programs' : 'models'}/${encodeURIComponent(hash)}/regenerate`, { method: 'POST', headers: headers() });
  return read<{ ok: boolean; job: string | null }>(r, 'regenerate');
}

/** The owner's cost meter (GET /api/admin/costs, llm/meter.ts) as one short line; null for anyone else. */
export async function costLine(): Promise<string | null> {
  if (!(await me().catch(() => ({ owner: false }))).owner) return null;
  const r = await fetch('/api/admin/costs', { headers: headers() });
  if (!r.ok) return null;
  const c = (await r.json()) as { today: { calls: number; costUsd: number }; last7: { costUsd: number } };
  const usd = (v: number) => `$${v < 1 ? v.toFixed(3) : v.toFixed(2)}`;
  return `LLM today ${usd(c.today.costUsd)} (${c.today.calls} calls) · 7 days ${usd(c.last7.costUsd)}`;
}
