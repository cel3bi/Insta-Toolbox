// Reads one Followers or Following list by account ID, resumably.
//
// Instagram serves these lists as offset pages over an order that can change
// between requests, so one pass can repeat some accounts and skip others.
// A read is "whole" only when it is proven:
// - clean pass: the list ended and every served row was a different account;
//   or
// - stable union: across passes the union stopped growing and covers at least
//   as many accounts as any pass served rows.
// Pages where the cursor moved further than the rows served mean Instagram
// hides some accounts from this list (seen live 2026-12-01: deactivated or
// restricted accounts, the same ones each read). "Whole" then means every
// account Instagram shows; the hidden count is reported, and the change
// engine's maybe-then-confirm step guards against a hidden set that shifts.
//
// After every page the reader hands back a checkpoint, so a reload, a worker
// restart or a stop resumes from the same page instead of starting over.

import { WatchError } from './errors.js';
import { parseFriendshipPage } from './parsers.js';

export const LIST_TYPES = Object.freeze(['followers', 'following']);
export const PAGE_SIZE = 25;
// A shuffled pass over a long list misses up to a third of it. Six passes
// still left one or two of 1,300 accounts unseen, so such a list was never
// whole and its unfollows were never reported (live 2026-12-25). Twelve leave
// room to see everyone and then prove it; a list that is whole stops earlier.
export const MAX_PASSES = 12;
export const MAX_PAGES_PER_PASS = 400;

const freshPass = () => ({ cursor: '', served: 0, ids: [], withheld: 0, lastOffset: 0, cursors: [], pages: 0 });

export function emptyCheckpoint(userId, list) {
  return { userId, list, pass: 1, union: {}, extras: {}, maxServed: 0, pages: 0, passes: [], current: freshPass() };
}

function validCheckpoint(checkpoint, userId, list) {
  return checkpoint && checkpoint.userId === userId && checkpoint.list === list
    && checkpoint.current && typeof checkpoint.union === 'object' && Number.isInteger(checkpoint.pass);
}

function result(state, whole, reason) {
  return {
    userId: state.userId,
    list: state.list,
    accounts: Object.entries(state.union).map(([id, username]) => ({ id, username })),
    extras: state.extras,
    whole,
    reason,
    passes: state.passes.length + (state.current.pages ? 1 : 0),
    pages: state.pages,
    served: Math.max(state.maxServed, state.current.served),
    // Accounts Instagram hid in the last finished pass.
    withheld: state.passes.length ? state.passes[state.passes.length - 1].withheld : state.current.withheld,
  };
}

export async function readList({
  client,
  userId,
  list,
  checkpoint = null,
  onCheckpoint = async () => {},
  signal,
  maxPasses = MAX_PASSES,
  maxPagesPerPass = MAX_PAGES_PER_PASS,
  label = list,
  // Big lists are read one pass per call: the unfinished union is kept in the
  // checkpoint and the next call adds a pass, so one person's long list never
  // spends the whole hourly request budget in one go (seen live 2026-12-01).
  spreadPassesAbove = Infinity,
  // Requests to leave in the hourly budget (see createRequestBudget).
  reserve = 0,
}) {
  if (!LIST_TYPES.includes(list)) throw new WatchError('blocked-request', 'Unknown list type.');
  const state = validCheckpoint(checkpoint, userId, list) ? structuredClone(checkpoint) : emptyCheckpoint(userId, list);

  while (state.pass <= maxPasses) {
    const pass = state.current;
    // Pages of the current pass.
    for (;;) {
      if (signal?.aborted) throw new WatchError('aborted', 'The check was stopped.');
      const params = { count: PAGE_SIZE, search_surface: 'follow_list_page', query: '', enable_groups: 'true' };
      if (list === 'following') params.includes_hashtags = 'false';
      if (pass.cursor) params.max_id = pass.cursor;
      const answer = await client.get(`/api/v1/friendships/${userId}/${list}/`, { params, expect: 'json', label, signal, reserve });
      const page = parseFriendshipPage(answer.json);
      if (page.limited) {
        await onCheckpoint(null);
        return result(state, false, 'instagram-limited');
      }
      const before = new Set(pass.ids);
      for (const row of page.rows) {
        state.union[row.id] = row.username;
        if (row.latestReelMedia) state.extras[row.id] = { latestReelMedia: row.latestReelMedia };
        if (!before.has(row.id)) {
          before.add(row.id);
          pass.ids.push(row.id);
        }
      }
      pass.served += page.served;
      pass.pages += 1;
      state.pages += 1;
      const offset = Number(page.nextMaxId);
      if (page.nextMaxId && Number.isSafeInteger(offset)) {
        const advance = offset - pass.lastOffset;
        if (advance > page.served) pass.withheld += advance - page.served;
        pass.lastOffset = offset;
      }
      const repeated = page.nextMaxId && pass.cursors.includes(page.nextMaxId);
      if (page.nextMaxId) pass.cursors.push(page.nextMaxId);
      pass.cursor = page.nextMaxId || '';
      const ended = !page.hasMore || !page.nextMaxId;
      if (ended || repeated || pass.pages >= maxPagesPerPass) {
        pass.natural = ended && !repeated;
        break;
      }
      await onCheckpoint(state);
      await client.pause(signal);
    }

    // Judge the finished pass.
    const pass2 = state.current;
    const unionBefore = state.passes.length ? state.passes[state.passes.length - 1].unionSize : 0;
    const unionSize = Object.keys(state.union).length;
    state.maxServed = Math.max(state.maxServed, pass2.served);
    state.passes.push({ served: pass2.served, unique: pass2.ids.length, withheld: pass2.withheld, natural: pass2.natural === true, unionSize });
    state.current = freshPass();
    if (!pass2.natural) {
      await onCheckpoint(null);
      return result(state, false, 'stopped-early');
    }
    if (pass2.served === pass2.ids.length) {
      await onCheckpoint(null);
      return result(state, true, 'clean-pass');
    }
    if (state.passes.length > 1 && unionSize === unionBefore && unionSize >= state.maxServed) {
      await onCheckpoint(null);
      return result(state, true, 'union-stable');
    }
    state.pass += 1;
    if (state.pass > maxPasses) break;
    await onCheckpoint(state);
    if (state.maxServed > spreadPassesAbove) {
      return { ...result(state, false, 'in-progress'), inProgress: true, nextPass: state.pass };
    }
    await client.pause(signal);
  }
  await onCheckpoint(null);
  return result(state, false, 'union-unstable');
}
