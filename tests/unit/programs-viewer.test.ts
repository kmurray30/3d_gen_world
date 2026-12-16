/**
 * The viewer's programs mode without the DOM (src/client/anim/programs-core.ts): items, what can be rated, the
 * filters and stepping, progress at 5 s a rating, and who plays which role on the stage.
 */
import { describe, expect, it } from 'vitest';
import { blocked, castOf, itemsOf, nextIndex, progress, rateable, stagePositions, tallyText, wanted, type ApiOffer, type VoteInfo } from '../../src/client/anim/programs-core';

const offer = (verb: string, o: Partial<ApiOffer> = {}): ApiOffer => ({ verb, cls: 'interact', roles: { self: 'actor', target: 'thing' }, hash: `h_${verb}`, body: { v: 2 }, rung: 0, validated: true, ...o });
const vote = (mine: VoteInfo['mine']): VoteInfo => ({ tally: { n: 1, up: mine === 'up' ? 1 : 0, meh: mine === 'meh' ? 1 : 0, down: mine === 'down' ? 1 : 0, lo: 0.2, hi: 1 }, mine, pinned: false, retired: false });

describe('programs mode: items and filters', () => {
  const items = [
    ...itemsOf('chair', 'man', [offer('sit'), offer('pick_up'), offer('sit', { roles: { self: 'actor', target: 'thing' }, hash: 'h_sit2' })]),
    ...itemsOf('toaster', 'man', [offer('toast', { roles: { self: 'thing' }, hash: null, body: null }), offer('insert', { validated: false, problems: ['BIND_FAILED on toaster~mirrored'] })]),
    ...itemsOf('sofa', 'dog', [offer('sit')]),
  ];

  it('keys items stably and tells what can be rated', () => {
    expect(items.map((i) => i.key)).toEqual(['chair|man|sit|0', 'chair|man|pick_up|0', 'chair|man|sit|1', 'toaster|man|toast|0', 'toaster|man|insert|0', 'sofa|dog|sit|0']);
    expect(items.map(rateable)).toEqual([true, true, true, false, false, true]);
    expect(blocked(items[3])).toBe('no program yet');
    expect(blocked(items[4])).toBe('not validated: BIND_FAILED on toaster~mirrored');
    expect(blocked(items[0])).toBeNull();
  });

  it('filters unrated (by hash: one vote rates every offer that serves the program), failing and by word', () => {
    const votes = new Map([['h_sit', vote('up')]]);
    const unrated = items.filter((i) => wanted(i, 'unrated', votes)).map((i) => i.key);
    // the sofa's sit is the same program as the chair's: rated too
    expect(unrated).toEqual(['chair|man|pick_up|0', 'chair|man|sit|1']);
    expect(items.filter((i) => wanted(i, 'failing', votes)).map((i) => i.key)).toEqual(['toaster|man|toast|0', 'toaster|man|insert|0']);
    expect(items.filter((i) => wanted(i, 'all', votes, 'sofa')).map((i) => i.key)).toEqual(['sofa|dog|sit|0']);
    // stepping wraps round and skips what the filter does not want
    const want = (i: (typeof items)[number]) => wanted(i, 'unrated', votes);
    expect(nextIndex(items, -1, 1, want)).toBe(1);
    expect(nextIndex(items, 1, 1, want)).toBe(2);
    expect(nextIndex(items, 2, 1, want)).toBe(1);
    expect(nextIndex(items, 1, -1, want)).toBe(2);
    expect(nextIndex(items, 0, 1, () => false)).toBeNull();
  });

  it('counts progress over distinct programs, with minutes left at 5 s a rating', () => {
    const p = progress(items, new Map([['h_sit', vote('down')]]));
    expect(p).toEqual({ total: 3, rated: 1, blocked: 2, offers: 6, minutesLeft: 1 });
    const many = itemsOf('x', 'man', Array.from({ length: 1100 }, (_, k) => offer(`v${k}`)));
    expect(progress(many, new Map()).minutesLeft).toBe(Math.ceil((1100 * 5) / 60));
  });

  it('shows a tally', () => {
    expect(tallyText(undefined)).toBe('No votes yet');
    expect(tallyText(vote('up'))).toMatch(/👍 1 .*1 vote, 0\.20–1\.00/);
  });
});

describe('programs mode: the stage', () => {
  it('casts roles on the actor, the thing, or another word', () => {
    expect(castOf({ self: 'actor', target: 'thing' }, 'chair', 'man')).toEqual({ self: 'actor', target: 'thing' });
    expect(castOf({ self: 'man', target: 'chair' }, 'chair', 'man')).toEqual({ self: 'actor', target: 'thing' });
    expect(castOf({ self: 'toaster' }, 'toaster', 'man')).toEqual({ self: 'thing' });
    expect(castOf({ self: 'toaster', item: 'slice of bread' }, 'toaster', 'man')).toEqual({ self: 'thing', item: { word: 'slice of bread' } });
    // a man and a man: self is the actor, the other the thing
    expect(castOf({ self: 'man', other: 'man' }, 'man', 'man')).toEqual({ self: 'actor', other: 'thing' });
    expect(castOf({ self: 'player', item: 'target' }, 'bread', 'dog')).toEqual({ self: 'actor', item: 'thing' });
  });

  it('stands the thing in front of the actor, facing it, apart by their sizes', () => {
    expect(stagePositions(0.3, 1)).toEqual({ actor: [0, 0, 0], thing: [0, 0, 1.9], thingYaw: 180 });
  });
});
