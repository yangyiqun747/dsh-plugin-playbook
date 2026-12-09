/**
 * Search ranking for the playbook store.
 *
 * Kept out of the tool definition so the selection rule - the part that decides
 * whether a model ever sees the experience that already exists - can be unit
 * tested without a tool runtime.
 *
 * Two rules here are deliberate, both backed by measurement (see docs/ROADMAP.md):
 *
 * 1. `draft` entries take part in search. `active` only controls whether an
 *    entry is published as a native skill; it says nothing about whether the
 *    experience is worth reading. Defaulting to `active` hid 90% of a real
 *    store from every query.
 * 2. A score below {@link MIN_SCORE} is noise, not a hit. A single character
 *    match somewhere in the body scores 1, which is how an unrelated entry used
 *    to come back as `命中 1/1`.
 *
 * @module playbook/search
 */
import { relevanceScore, scoreEntry } from './store.js';

/**
 * Below this score a result is noise: a body-only substring match scores 1,
 * while a title match (5), a tag match (4-6) or an `whenToUse` match (3) clears it.
 */
export const MIN_SCORE = 2;

/**
 * Select the entries worth showing for one query.
 *
 * With neither a query nor tags there is nothing to rank against, so the result
 * is a browsing list ordered by `updated` (newest first) rather than a ranking.
 *
 * @param {Array<object>} entries Entries as returned by `listPlaybooks`.
 * @param {{query?: string, tags?: string[], status?: string, limit?: number}} [options]
 * @returns {{total: number, browsing: boolean, belowThreshold: number,
 *   results: Array<{entry: object, score: number}>}}
 */
export function selectMatches(entries, { query = '', tags = [], status = 'any', limit = 5 } = {}) {
  const all = Array.isArray(entries) ? entries : [];
  // `archived` is retired on purpose: it stays in the store for restore and
  // for the panel, but it must not come back from an ordinary query. Asking
  // for it explicitly (`status: 'archived'`) is still allowed.
  const visible = all.filter(entry => entry.status !== 'archived');
  const candidates = status === 'any' ? visible : all.filter(entry => entry.status === status);
  const wantedTags = Array.isArray(tags) ? tags : [];
  const browsing = String(query).trim() === '' && wantedTags.length === 0;

  if (browsing) {
    const recent = [...candidates].sort((left, right) => String(right.updated ?? '').localeCompare(String(left.updated ?? '')));
    return {
      total: candidates.length,
      browsing: true,
      belowThreshold: 0,
      results: recent.slice(0, limit).map(entry => ({ entry, score: 0 })),
    };
  }

  const scored = candidates.map(entry => ({
    entry,
    relevance: relevanceScore(entry, { query, tags: wantedTags }),
    // Rank by relevance *and* track record, but only among entries that
    // already cleared the relevance floor.
    score: scoreEntry(entry, { query, tags: wantedTags }),
  }));
  const relevant = scored.filter(item => item.relevance >= MIN_SCORE);
  relevant.sort((left, right) => right.score - left.score);
  return {
    total: candidates.length,
    browsing: false,
    belowThreshold: scored.length - relevant.length,
    results: relevant.slice(0, limit),
  };
}
