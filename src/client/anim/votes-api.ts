/**
 * The votes API for the viewer's programs and models modes (design §4.5): a thin local stand-in with the same
 * functions as src/client/net/votes.ts (another step's file, which replaces this one with a re-export):
 *
 *   POST /api/votes {target, hash, vote}  (header X-Device)  -> {ok, tally, pinned, retired, regenerating}
 *   GET  /api/votes?target=program&hashes=a,b                -> {[hash]: {tally, mine, pinned, retired}}
 *   GET  /api/me                                             -> {owner}
 *
 * (The owner's regenerate, POST /api/programs/:hash/regenerate, is called from programs.ts.)
 */
export type VoteTarget = 'program' | 'model';
export type Vote = 'up' | 'meh' | 'down';

export interface Tally {
  n: number;
  up: number;
  meh: number;
  down: number;
  /** The 95% Wilson interval of the votes (up 1, meh 0.5, down 0). */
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

export interface VoteState {
  tally: Tally;
  /** This device's vote (or the owner's, for the owner). */
  mine: Vote | null;
  pinned: boolean;
  retired: boolean;
}

const DEVICE_KEY = 'pw.device';
let device: string | null = null;

/** A random id this browser keeps, one voter per device (§4.5). */
export function deviceId(): string {
  if (device) return device;
  try {
    device = localStorage.getItem(DEVICE_KEY);
  } catch {
    /* private mode */
  }
  if (!device) {
    const b = new Uint8Array(12);
    crypto.getRandomValues(b);
    device = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
    try {
      localStorage.setItem(DEVICE_KEY, device);
    } catch {
      /* private mode: one id for this page's life */
    }
  }
  return device;
}

async function fail(r: Response): Promise<never> {
  const msg = ((await r.json().catch(() => ({}))) as { error?: string }).error ?? `${r.status}`;
  throw Object.assign(new Error(msg), { status: r.status });
}

export async function vote(target: VoteTarget, hash: string, v: Vote): Promise<VoteResult> {
  const r = await fetch('/api/votes', { method: 'POST', headers: { 'content-type': 'application/json', 'X-Device': deviceId() }, body: JSON.stringify({ target, hash, vote: v }) });
  if (!r.ok) return fail(r);
  return (await r.json()) as VoteResult;
}

export async function votesFor(target: VoteTarget, hashes: readonly string[]): Promise<Record<string, VoteState>> {
  if (!hashes.length) return {};
  const r = await fetch(`/api/votes?target=${target}&hashes=${hashes.map(encodeURIComponent).join(',')}`, { headers: { 'X-Device': deviceId() }, cache: 'no-store' });
  if (!r.ok) return fail(r);
  return (await r.json()) as Record<string, VoteState>;
}

export async function me(): Promise<{ owner: boolean }> {
  const r = await fetch('/api/me', { headers: { 'X-Device': deviceId() }, cache: 'no-store' });
  if (!r.ok) return { owner: false };
  return (await r.json()) as { owner: boolean };
}
