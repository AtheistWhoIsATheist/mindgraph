import { APP_CONFIG } from '../config';
import type { DiscourseEdgeRecord } from '../schema';
import { sha256Hex } from './verify';

const STOP_WORDS = new Set([
  'about', 'above', 'after', 'again', 'against', 'all', 'also', 'always', 'among',
  'and', 'another', 'any', 'are', 'around', 'because', 'been', 'before', 'being',
  'between', 'both', 'but', 'cannot', 'could', 'does', 'doing', 'down', 'during',
  'each', 'either', 'even', 'every', 'first', 'for', 'from', 'further', 'have',
  'having', 'here', 'hers', 'herself', 'him', 'himself', 'his', 'how', 'however',
  'into', 'its', 'itself', 'just', 'less', 'like', 'made', 'make', 'many', 'may',
  'might', 'more', 'most', 'much', 'must', 'neither', 'never', 'nor', 'not', 'now',
  'often', 'once', 'one', 'only', 'other', 'others', 'our', 'ours', 'out', 'over',
  'own', 'perhaps', 'rather', 'same', 'see', 'seem', 'seems', 'shall', 'she',
  'should', 'since', 'some', 'still', 'such', 'than', 'that', 'the', 'their',
  'theirs', 'them', 'themselves', 'then', 'there', 'therefore', 'these', 'they',
  'this', 'those', 'though', 'through', 'thus', 'under', 'until', 'upon', 'very',
  'was', 'were', 'what', 'when', 'where', 'whether', 'which', 'while', 'who',
  'whom', 'whose', 'why', 'will', 'with', 'within', 'without', 'would', 'yet',
]);

export function tokenizeForDiscourse(text: string): string[] {
  const matches = text.toLowerCase().match(/[\p{L}\p{M}]{4,}/gu) ?? [];
  return matches.filter((token) => !STOP_WORDS.has(token));
}

/**
 * Layer B — Discourse Co-occurrence graph.
 * Computed deterministically from text with a moving window of WINDOW_SIZE tokens.
 * Stored strictly separate from Layer A assertion edges and carries no epistemological status.
 */
export function computeDiscourseCooccurrence(
  sourceId: string,
  sourceText: string,
  windowSize: number = APP_CONFIG.WINDOW_SIZE,
  maxEdgesPerSource = 120,
): DiscourseEdgeRecord[] {
  const tokens = tokenizeForDiscourse(sourceText);
  if (tokens.length < 2) return [];

  const counts = new Map<string, number>();

  for (let i = 0; i < tokens.length; i++) {
    const a = tokens[i];
    const limit = Math.min(tokens.length, i + windowSize);
    for (let j = i + 1; j < limit; j++) {
      const b = tokens[j];
      if (a === b) continue;
      const [left, right] = a < b ? [a, b] : [b, a];
      const key = `${left}|${right}`;
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }

  return Array.from(counts.entries())
    .filter(([, weight]) => weight >= 2)
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, maxEdgesPerSource)
    .map(([key, weight]) => {
      const [term_a, term_b] = key.split('|');
      return {
        id: `d:${sha256Hex(`${sourceId}|${windowSize}|${term_a}|${term_b}`).slice(0, 16)}`,
        term_a,
        term_b,
        weight,
        window_size: windowSize,
        source_id: sourceId,
      };
    });
}
