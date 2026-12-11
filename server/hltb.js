'use strict';

const { TITLE_LOOKUP_MIN_LENGTH } = require('./constants');

const BASE_URL = 'https://howlongtobeat.com';
// Bundle discovery can select obsolete endpoints without /init support.
const SEARCH_PATH = '/api/search/site';
const CACHE_MS = 30 * 60 * 1000;
const SESSION_MS = 10 * 60 * 1000;
const TIMEOUT_MS = 20_000;
const USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/131 Safari/537.36';
const QUERY_MAX_LENGTH = 220;
const RESULT_LIMIT = 20;
const HLTB_COVER_LIMIT = 12;
const cache = new Map();
let session = null;
let queue = Promise.resolve();

class HltbSessionError extends Error {}

async function readJson(response) {
  try {
    return await response.json();
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    throw new HltbSessionError('HowLongToBeat returned an unexpected response. Try again shortly.', { cause: error });
  }
}

function normalize(value) {
  return String(value || '').replace(/[™®©]/g, '').normalize('NFKD').replace(/\p{M}/gu, '').toLocaleLowerCase()
    .replace(/&/g, ' and ').replace(/[^\p{L}\p{N}]+/gu, ' ').trim().replace(/\s+/g, ' ');
}

function similarity(left, right) {
  const a = normalize(left); const b = normalize(right);
  if (!a || !b) return 0;
  if (a === b) return 1;
  const previous = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let row = 1; row <= a.length; row++) {
    let diagonal = previous[0]; previous[0] = row;
    for (let column = 1; column <= b.length; column++) {
      const above = previous[column];
      previous[column] = Math.min(previous[column] + 1, previous[column - 1] + 1, diagonal + (a[row - 1] === b[column - 1] ? 0 : 1));
      diagonal = above;
    }
  }
  return Math.max(0, 1 - previous[b.length] / Math.max(a.length, b.length));
}

async function request(url, options = {}) {
  const response = await fetch(url, { ...options, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) throw new Error(`HLTB returned HTTP ${response.status}.`);
  return response;
}

async function createSession() {
  const headers = { 'User-Agent': USER_AGENT, Referer: `${BASE_URL}/` };
  const auth = await readJson(await request(`${BASE_URL}${SEARCH_PATH}/init?t=${Date.now()}`, { headers }));
  if (!auth?.token) throw new HltbSessionError('HLTB authentication is temporarily unavailable.');
  return { at: Date.now(), path: SEARCH_PATH, token: auth.token };
}

async function activeSession() {
  if (!session || Date.now() - session.at > SESSION_MS) session = await createSession();
  return session;
}

function hours(seconds) {
  const value = Number(seconds);
  return Number.isFinite(value) && value > 0 ? Math.round(value / 36) / 100 : null;
}

function coverUrl(filename) {
  const clean = String(filename || '').trim();
  return clean && !/[\\/?#]/.test(clean) && /\.(?:jpe?g|png|webp)$/i.test(clean)
    ? `${BASE_URL}/games/${encodeURIComponent(clean)}` : '';
}

function parseGame(game, query) {
  return {
    id: Number(game.game_id), title: String(game.game_name || '').trim(),
    url: `${BASE_URL}/game/${Number(game.game_id)}`,
    mainStory: hours(game.comp_main), mainExtra: hours(game.comp_plus),
    completionist: hours(game.comp_100), allStyles: hours(game.comp_all), coverUrl: coverUrl(game.game_image),
    similarity: Math.round(similarity(query, game.game_name) * 10_000) / 10_000,
  };
}

async function fetchSearch(title) {
  const auth = await activeSession();
  const payload = {
    searchType: 'games', searchTerms: title.split(/\s+/), searchPage: 1, size: 20,
    searchOptions: { games: { userId: 0, platform: '', sortCategory: 'popular', rangeCategory: 'main',
      rangeTime: { min: 0, max: 0 }, gameplay: { perspective: '', flow: '', genre: '', difficulty: '' },
      year: '', modifier: '' }, users: { sortCategory: 'postcount' },
    lists: { sortCategory: 'follows' }, filter: '', sort: 0, randomizer: 0 }, useCache: true,
  };
  const response = await fetch(`${BASE_URL}${auth.path}`, {
    method: 'POST', signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'User-Agent': USER_AGENT,
      Referer: `${BASE_URL}/`, Origin: BASE_URL, 'x-auth-token': String(auth.token),
    },
    body: JSON.stringify(payload),
  });
  if (response.status === 401 || response.status === 403) {
    throw new HltbSessionError(`HLTB returned HTTP ${response.status}.`);
  }
  if (!response.ok) throw new Error(`HLTB returned HTTP ${response.status}.`);
  const body = await readJson(response);
  return (Array.isArray(body?.data) ? body.data : []).map(game => parseGame(game, title))
    .filter(game => game.id && game.title).sort((left, right) => right.similarity - left.similarity).slice(0, RESULT_LIMIT);
}

async function searchWithSessionRetry(title) {
  try {
    return await fetchSearch(title);
  } catch (error) {
    if (!(error instanceof HltbSessionError)) throw error;
    session = null;
  }

  try {
    return await fetchSearch(title);
  } catch (error) {
    if (error instanceof HltbSessionError) session = null;
    throw error;
  }
}

async function search(title) {
  const clean = String(title || '').trim().slice(0, QUERY_MAX_LENGTH);
  if (clean.length < TITLE_LOOKUP_MIN_LENGTH) throw new Error('Type at least two characters.');
  const key = normalize(clean); const hit = cache.get(key);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.results;
  const run = queue.catch(() => {}).then(() => searchWithSessionRetry(clean));
  queue = run.then(() => undefined, () => undefined);
  const results = await run;
  // Empty responses may be transient; cache only successful matches.
  if (results.length) cache.set(key, { at: Date.now(), results });
  return results;
}

async function searchCovers(title) {
  return (await search(title)).filter(item => item.coverUrl).slice(0, HLTB_COVER_LIMIT).map(item => ({
    providerGameId: item.id, gameTitle: item.title, url: item.coverUrl, thumbnailUrl: `${item.coverUrl}?width=100`,
    width: null, height: null, style: 'HLTB game cover', source: 'hltb', sourceUrl: item.url,
  }));
}

module.exports = { coverUrl, hours, normalize, parseGame, search, searchCovers, similarity };
