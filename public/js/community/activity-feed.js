import { ratingStars } from '../ui-helpers/rating-stars.js';
import { bindActivityPreviews } from './activity-previews.js';
import { roleBadgesMarkup } from '../account/role-badges.js';
import { formatAnnouncementBody } from './announcement-format.js';
import { controllerLoaderMarkup } from '../ui-helpers/controller-loader.js';
import { openPublicProfile } from '../account/public-profile.js';
import { platformDisplayName, platformThemeClass } from '../library/platforms.js';
import { UI_LOCALE, UI_TIMING } from '../core/ui-policy.js';

const escapeHtml = value => String(value ?? '').replace(/[&<>'"]/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', "'": '&#39;', '"': '&quot;' }[char]));
const PEGI_ACTIVITY_COLORS = Object.freeze({
  3: '#4fbd69',
  7: '#83bd46',
  12: '#e4b447',
  16: '#e67b45',
  18: '#df5656',
});
function pegiGameLinkStyle(rating) {
  const color = PEGI_ACTIVITY_COLORS[rating];
  return color ? ` style="color:${color};text-decoration-color:${color}"` : '';
}
function age(value) {
  const seconds = Math.max(0, Math.round((Date.now() - new Date(value.replace(' ', 'T') + 'Z')) / 1000));
  if (seconds < 60) return 'now';
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  const hours = Math.floor(seconds / 3600);
  if (hours < 24) return `${hours}h`;
  const days = Math.floor(hours / 24);
  const remainingHours = hours % 24;
  return remainingHours ? `${days}d ${remainingHours}h` : `${days}d`;
}
function preview(content, url, kind, alt, detail = '') {
  if (!url && !detail) return content;
  return `<span class="activity-preview-trigger activity-preview-trigger--${kind}">${content}${url ? `<img src="${escapeHtml(url)}" alt="${escapeHtml(alt)}">` : ''}${detail}</span>`;
}
export function dismissActivityPreview(link) {
  const trigger = link?.closest?.('.activity-preview-trigger');
  if (!trigger) return;
  trigger.classList.add('activity-preview-dismissed');
  // Blur the link so :focus-within cannot pin its preview behind the modal.
  if (typeof link.blur === 'function') link.blur();
  trigger.addEventListener('pointerleave', () => trigger.classList.remove('activity-preview-dismissed'), { once: true });
}
function userLabel(entry) {
  const level = Number(entry.userLevel);
  const profile = Number.isFinite(level)
    ? `<span class="activity-preview-profile"><b>LV ${level}</b>${entry.userTitle ? `<small>${escapeHtml(entry.userTitle)}</small>` : ''}</span>`
    : '';
  const username = escapeHtml(entry.username);
  const name = entry.publicProfile
    ? `<button type="button" class="activity-profile-button" data-public-profile="${username}" aria-label="Open ${username}'s public profile">${username}</button>`
    : `<b>${username}</b>`;
  return `<span class="activity-identity">${preview(name, entry.avatarUrl, 'avatar', `${entry.username} avatar`, profile)}${roleBadgesMarkup(entry)}</span>`;
}
const GAME_STATUS_PHRASES = Object.freeze({
  backlog: 'moved {game} to their backlog',
  playing: 'started playing {game}',
  completed: 'completed {game}',
  paused: 'paused {game}',
  abandoned: 'abandoned {game}',
});
function actionText(kind, text) {
  return `<span class="activity-action activity-action--${kind}">${text}</span>`;
}
function phrase(entry) {
  const user = userLabel(entry);
  if (['catalogue_contribution', 'game_rating', 'game_status'].includes(entry.type)) {
    const rating = [3, 7, 12, 16, 18].includes(Number(entry.gamePegi)) ? Number(entry.gamePegi) : null;
    const title = escapeHtml(entry.gameTitle);
    const game = entry.gameSlug
      ? preview(`<a class="activity-game-link${rating ? ` activity-game-link--pegi-${rating}` : ''}"${pegiGameLinkStyle(rating)} href="/game/${encodeURIComponent(entry.gameSlug)}">${title}</a>`, entry.coverUrl, 'cover', `${entry.gameTitle} cover`)
      : `<strong>${title}</strong>`;
    const platform = entry.gamePlatform ? `<span class="activity-platform-tag ${platformThemeClass(entry.gamePlatform)}">${escapeHtml(platformDisplayName(entry.gamePlatform))}</span>` : '';
    if (entry.type === 'game_rating') {
      const score = Number(entry.gameRating);
      return `${user} ${actionText('rated', 'rated')} ${game}${platform} <span class="rating-stars activity-game-score" role="img" aria-label="${score} out of 5 stars">${ratingStars(score)}</span>`;
    }
    if (entry.type === 'game_status') {
      const status = Object.hasOwn(GAME_STATUS_PHRASES, entry.playStatus) ? entry.playStatus : 'status';
      const message = GAME_STATUS_PHRASES[status] || 'updated their play status for {game}';
      const [before, after] = message.split('{game}');
      const suffix = after && ` ${actionText(status, after.trim())}`;
      return `${user} ${actionText(status, before.trim())} ${game}${platform}${suffix}`;
    }
    return `${user} contributed ${game}${platform} to the Kat·a·log.`;
  }
  const template = escapeHtml(entry.template || '');
  const themed = ['join', 'crew_join', 'level_up'].includes(entry.type);
  const base = template.split(/({name})/).map(part => {
    if (part === '{name}') return user;
    const message = part.replaceAll('{level}', escapeHtml(entry.level));
    return themed && message.trim() ? actionText(entry.type, message) : message;
  }).join('');
  if (entry.type === 'level_up' && entry.titleGained) return `${base} <em>New title: ${escapeHtml(entry.title)}.</em>`;
  return base;
}
function activityTime(createdAt) {
  return `<time datetime="${escapeHtml(createdAt)}">${age(createdAt)}</time>`;
}
function card(entry) {
  const time = activityTime(entry.createdAt);
  if (entry.type === 'announcement') return announcementCard(entry, { time });
  return `<article class="activity-entry activity-entry--${escapeHtml(entry.type)}"><p>${phrase(entry)}</p>${time}</article>`;
}
function announcementCard(entry, { pin = '', time = '' } = {}) {
  const classes = pin ? 'activity-pinned-card' : 'activity-entry activity-entry--announcement';
  return `<fieldset class="activity-announcement-frame ${classes}"><legend>${pin}${escapeHtml(entry.title)}</legend><div class="activity-announcement-content"><div class="activity-announcement-body">${formatAnnouncementBody(entry.body)}</div>${time}</div></fieldset>`;
}
function pinnedCard(entry) {
  const pinIcon = `<svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
    <line x1="12" y1="17" x2="12" y2="22"/><path d="M5 17h14v-1.76a2 2 0 0 0-1.11-1.79l-1.78-.9A2 2 0 0 1 15 10.76V6h1a2 2 0 0 0 0-4H8a2 2 0 0 0 0 4h1v4.76a2 2 0 0 1-1.11 1.79l-1.78.9A2 2 0 0 0 5 15.24Z"/>
  </svg>`;
  return announcementCard(entry, { pin: pinIcon });
}
function timestamp(value) { return new Date(String(value || '').replace(' ', 'T') + 'Z'); }
function dayLabel(value) {
  const date = timestamp(value); const today = new Date(); const yesterday = new Date(); yesterday.setDate(today.getDate() - 1);
  if (date.toDateString() === today.toDateString()) return 'Today';
  if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return new Intl.DateTimeFormat(UI_LOCALE, { weekday: 'short', day: 'numeric', month: 'short', year: date.getFullYear() === today.getFullYear() ? undefined : 'numeric' }).format(date);
}
const ACTIVITY_COLLAPSE_THRESHOLD = 6;
const SIGNAL_MOBILE_QUERY = '(max-width: 760px)';
const KATALOG_ACTIVITY_TYPES = new Set(['catalogue_contribution']);
function activityLane(entry) {
  if (entry.type === 'announcement') return entry.featured ? 'announcement' : 'katalog';
  return KATALOG_ACTIVITY_TYPES.has(entry.type) ? 'katalog' : 'collector';
}
function collapsibleKind(entry) {
  if (entry.type === 'catalogue_contribution') return 'contributions';
  if (entry.type === 'game_rating') return 'ratings';
  if (entry.type === 'game_status' && Object.hasOwn(GAME_STATUS_PHRASES, entry.playStatus)) return 'play-updates';
  return null;
}
function activityGroup(entries, id, key, kind) {
  const entry = entries[0];
  const count = entries.length;
  const labels = {
    contributions: ['contributed games', `contributed ${count} games`],
    'play-updates': ['play updates', `made ${count} play updates`],
    ratings: ['ratings', `rated ${count} games`],
  };
  const [noun, summary] = labels[kind];
  const description = escapeHtml(`${entry.username}'s ${count} ${noun}`);
  return `<section class="activity-entry-group activity-entry-group--${kind}">
    <div class="activity-group-summary">${userLabel(entry)}<button type="button" class="activity-group-toggle" data-activity-group-toggle="${id}" data-activity-group-key="${escapeHtml(key)}" data-activity-group-description="${description}" aria-controls="${id}" aria-expanded="false" aria-label="Show ${description}"><span class="activity-group-chevron" aria-hidden="true">▶</span><span class="activity-group-count">${summary}</span></button>${activityTime(entry.createdAt)}</div>
    <div class="activity-group-items" id="${id}" hidden>${entries.map(card).join('')}</div>
  </section>`;
}
function collapseActivity(entries, dayIndex, dayKey, idPrefix) {
  const groups = new Map();
  const entryGroups = new Map();
  for (const entry of entries) {
    const kind = collapsibleKind(entry);
    if (!kind || !entry.username) continue;
    const key = JSON.stringify([dayKey, kind, entry.username]);
    const group = groups.get(key) || { key, kind, entries: [] };
    group.entries.push(entry);
    groups.set(key, group);
    entryGroups.set(entry, group);
  }
  let groupIndex = 0;
  return entries.map(entry => {
    const group = entryGroups.get(entry);
    if (!group || group.entries.length < ACTIVITY_COLLAPSE_THRESHOLD) return card(entry);
    if (entry !== group.entries[0]) return '';
    return activityGroup(group.entries, `${idPrefix}-group-${dayIndex}-${groupIndex++}`, group.key, group.kind);
  }).join('');
}
function groupedCards(entries, idPrefix = 'activity') {
  const groups = new Map();
  for (const entry of entries) {
    const key = timestamp(entry.createdAt).toDateString();
    const group = groups.get(key) || { key, label: dayLabel(entry.createdAt), entries: [] };
    group.entries.push(entry); groups.set(key, group);
  }
  return [...groups.values()].map((group, index) => `<section class="activity-day"><h3>${escapeHtml(group.label)}</h3><div>${collapseActivity(group.entries, index, group.key, idPrefix)}</div></section>`).join('');
}
function laneMarkup(entries, lane, heading, description) {
  const laneEntries = entries.filter(entry => activityLane(entry) === lane);
  const empty = lane === 'katalog' ? 'No Kat·a·log updates in range.' : 'No collector signals in range.';
  return `<section class="activity-column activity-column--${lane}">
    <header><h3>${heading}</h3><p>${description}</p></header>
    <div class="activity-column-stream">${laneEntries.length ? groupedCards(laneEntries, `activity-${lane}`) : `<p class="activity-feed-empty">${empty}</p>`}</div>
  </section>`;
}
function newspaperCards(entries) {
  const announcements = entries.filter(entry => activityLane(entry) === 'announcement');
  const announcementMarkup = announcements.length
    ? `<div class="activity-newspaper-announcements">${groupedCards(announcements, 'activity-announcement')}</div>`
    : '';
  return `${announcementMarkup}<div class="activity-newspaper">
    ${laneMarkup(entries, 'katalog', 'KAT·A·LOG // UPDATES', 'Games and news from the shared index.')}
    ${laneMarkup(entries, 'collector', 'COLLECTORS // SIGNAL', 'New curators, crews, levels, ratings, and play updates.')}
  </div>`;
}
export function createActivityFeed() {
  const hosts = () => [...document.querySelectorAll('[data-activity-feed]')];
  const mobileLayout = window.matchMedia(SIGNAL_MOBILE_QUERY);
  let rolloverTimer = null; let refreshTimer = null; let source = null; let cachedPayload = null; let cachedAt = 0; let loading = null; let layoutListening = false;
  function setGroupExpanded(host, groupKey, expanded) {
    host.querySelectorAll('[data-activity-group-key]').forEach(toggle => {
      if (toggle.dataset.activityGroupKey !== groupKey) return;
      const list = host.querySelector(`#${CSS.escape(toggle.dataset.activityGroupToggle)}`);
      if (!list) return;
      list.hidden = !expanded;
      toggle.setAttribute('aria-expanded', String(expanded));
      toggle.setAttribute('aria-label', `${expanded ? 'Hide' : 'Show'} ${toggle.dataset.activityGroupDescription}`);
    });
  }
  function bindInteractions(host) {
    bindActivityPreviews();
    if (host.dataset.activityGroupsBound === 'true') return;
    host.dataset.activityGroupsBound = 'true';
    host.addEventListener('click', event => {
      const profile = event.target.closest('[data-public-profile]');
      if (profile) {
        event.preventDefault(); event.stopPropagation(); dismissActivityPreview(profile);
        void openPublicProfile(profile.dataset.publicProfile); return;
      }
      const toggle = event.target.closest('[data-activity-group-toggle]'); if (!toggle) return;
      setGroupExpanded(host, toggle.dataset.activityGroupKey, toggle.getAttribute('aria-expanded') !== 'true');
    });
  }
  function render(targets, body) {
    const entries = body.entries || []; const pinned = body.pinned || null;
    for (const host of targets) {
      const expandedKeys = new Set([...host.querySelectorAll('[data-activity-group-key][aria-expanded="true"]')].map(toggle => toggle.dataset.activityGroupKey));
      const limit = host.dataset.activityLimit === 'all' ? entries.length : Math.max(1, Number(host.dataset.activityLimit) || 3);
      const featured=entries.filter(entry=>activityLane(entry)==='announcement');
      const visible=[...featured,...entries.filter(entry=>activityLane(entry)!=='announcement').slice(0,limit)];
      const pinnedMarkup = pinned ? pinnedCard(pinned) : '';
      const desktopNewspaper = host.dataset.activityLayout === 'newspaper' && !mobileLayout.matches;
      const entriesMarkup = desktopNewspaper
        ? newspaperCards(visible)
        : visible.length
          ? (host.dataset.activityGrouped === 'true' ? groupedCards(visible, host.dataset.activityLayout === 'newspaper' ? 'activity-mobile' : 'activity') : visible.map(card).join(''))
          : '';
      host.innerHTML = pinnedMarkup || entriesMarkup ? `${pinnedMarkup}${entriesMarkup}` : '<p class="activity-feed-empty">Quiet channel. New signal soon.</p>';
      for (const groupKey of expandedKeys) setGroupExpanded(host, groupKey, true);
      host.dataset.activityLoaded = 'true'; bindInteractions(host);
    }
  }
  function scheduleSignalLoaders(targets) {
    return setTimeout(() => {
      for (const host of targets) {
        if (!host.classList.contains('signal-feed') || host.dataset.activityLoaded === 'true') continue;
        host.innerHTML = `<div class="library-loader signal-feed-loader" role="status">${controllerLoaderMarkup('Tuning the signal…')}</div>`;
      }
    }, UI_TIMING.signalLoaderDelayMs);
  }
  async function load({ force = false } = {}) {
    const targets = hosts();
    if (!targets.length) return;
    if (cachedPayload) render(targets, cachedPayload);
    if (!force && cachedPayload && Date.now() - cachedAt < UI_TIMING.signalCacheMs) return;
    if (loading) return loading;
    const loaderTimer = cachedPayload ? null : scheduleSignalLoaders(targets);
    loading = (async () => {
      try {
        const response = await fetch('/api/activity', { cache: 'no-store' }); const body = await response.json();
        cachedPayload = body; cachedAt = Date.now(); render(hosts(), body);
      } catch {
        if (!cachedPayload) for (const host of hosts()) { host.innerHTML = '<p class="activity-feed-empty">Signal temporarily unavailable.</p>'; host.dataset.activityLoaded = 'true'; }
      } finally { if (loaderTimer) clearTimeout(loaderTimer); loading = null; }
    })();
    return loading;
  }
  function refreshLayout() {
    if (cachedPayload && hosts().some(host => host.dataset.activityLayout === 'newspaper')) render(hosts(), cachedPayload);
  }
  function scheduleRollover(){
    clearTimeout(rolloverTimer);const now=new Date(),next=new Date(now);next.setHours(24,0,0,0);
    rolloverTimer=setTimeout(()=>{if(cachedPayload)render(hosts(),cachedPayload);scheduleRollover();},next.getTime()-now.getTime());
  }
  function start() {
    scheduleRollover();
    if (!layoutListening) { mobileLayout.addEventListener('change', refreshLayout); layoutListening = true; }
    void load();
    source?.close();
    const stream = new EventSource('/api/activity/stream');
    source = stream;
    function scheduleRefresh() {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(async () => {
        await loading;
        if (source === stream) void load({ force: true });
      }, UI_TIMING.signalRefreshDebounceMs);
    }
    stream.addEventListener('open', scheduleRefresh);
    stream.addEventListener('activity-changed', scheduleRefresh);
  }
  return { start, stop: () => {
    clearTimeout(rolloverTimer);rolloverTimer=null;
    clearTimeout(refreshTimer); refreshTimer = null; source?.close(); source = null;
    if (layoutListening) { mobileLayout.removeEventListener('change', refreshLayout); layoutListening = false; }
  }, load };
}
