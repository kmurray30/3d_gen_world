/**
 * Every word that has a code-drawn figure, for the animation viewer: where it is filed (district and group), how
 * many click entries its act has, and a search that ranks exact, prefix and word-start matches first.
 */
import '../../shared/figure/catalog/index';
import { figureKeys, getFigure } from '../../shared/figure/items';
import { catalog } from '../../shared/figure/catalog/registry';
import { DISTRICTS } from '../../shared/figure/catalog/types';

const SAMPLE_GROUPS: Record<string, string> = {
  people: 'people',
  animals: 'animals',
  fantasy: 'fantasy',
  nature: 'nature',
  village: 'village',
  things: 'things',
};

export interface WordWhere {
  district: string;
  group: string;
}

export class WordIndex {
  readonly words: string[];
  private readonly lower: string[];
  private readonly at = new Map<string, number>();
  private readonly hay: string[];
  private readonly clickCounts = new Map<string, number>();

  constructor(words: string[] = figureKeys()) {
    this.words = words;
    this.lower = words.map((w) => w.toLowerCase());
    words.forEach((w, i) => this.at.set(w, i));
    // what else a search looks at, after the word itself: its district and group
    this.hay = words.map((w) => {
      const where = this.where(w);
      return `${where.district} ${where.group}`.toLowerCase();
    });
  }

  get size(): number {
    return this.words.length;
  }

  indexOf(word: string): number {
    return this.at.get(word) ?? -1;
  }

  has(word: string): boolean {
    return this.at.has(word);
  }

  /** Where the town files it: the catalog's district and group; the hand-made samples say which kind they are. */
  where(word: string): WordWhere {
    const en = catalog().get(word);
    if (en) return { district: DISTRICTS[en.d]?.title ?? en.d, group: en.extra ? 'act props' : en.g };
    const fig = getFigure(word);
    return { district: 'Samples', group: fig ? (SAMPLE_GROUPS[fig.group] ?? fig.group) : '' };
  }

  /** How many click entries its act has (at least 1: a thing without an act reacts). Builds the figure once. */
  clicks(word: string): number {
    let n = this.clickCounts.get(word);
    if (n === undefined) {
      n = Math.max(1, getFigure(word)?.act?.click?.length ?? 0);
      this.clickCounts.set(word, n);
    }
    return n;
  }

  /** Up to `limit` words for a query: exact, then prefix, then a word inside it, then anywhere, then by group. */
  search(query: string, limit = 12): string[] {
    const q = query.toLowerCase().trim().replace(/\s+/g, ' ');
    if (!q) return [];
    const hits: Array<{ i: number; tier: number }> = [];
    for (let i = 0; i < this.lower.length; i++) {
      const w = this.lower[i];
      let tier = -1;
      if (w === q) tier = 0;
      else if (w.startsWith(q)) tier = 1;
      else if (w.includes(` ${q}`) || w.includes(`(${q}`) || w.includes(`-${q}`)) tier = 2;
      else if (w.includes(q)) tier = 3;
      else if (q.length > 2 && this.hay[i].includes(q)) tier = 4;
      if (tier >= 0) hits.push({ i, tier });
    }
    hits.sort((a, b) => a.tier - b.tier || this.lower[a.i].length - this.lower[b.i].length || (this.lower[a.i] < this.lower[b.i] ? -1 : 1));
    return hits.slice(0, limit).map((h) => this.words[h.i]);
  }
}
