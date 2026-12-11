import {openAccountEditor} from './account-editor.js';
import { api, button, cell, emptyRow, formatDate, geoLocation } from './core.js';

const ACCOUNT_COLUMN_COUNT = 12;
const STALE_AFTER_DAYS = 30;
const accountsBody = document.getElementById('accounts-body');
const countryTooltip = document.createElement('span');
countryTooltip.className = 'admin-country-tooltip';
countryTooltip.setAttribute('aria-hidden', 'true');
countryTooltip.hidden = true;
document.body.append(countryTooltip);

function hideCountryTooltip() {
  countryTooltip.hidden = true;
}

function showCountryTooltip(event) {
  const flag = event.target.closest('.geo-flag');
  if (!flag) return;
  const anchor = flag.getBoundingClientRect();
  const gap = 6;
  const margin = 8;
  countryTooltip.textContent = flag.alt;
  countryTooltip.hidden = false;
  const { offsetWidth, offsetHeight } = countryTooltip;
  const maxLeft = document.documentElement.clientWidth - offsetWidth - margin;
  const centeredLeft = anchor.left + (anchor.width - offsetWidth) / 2;
  const above = anchor.top - offsetHeight - gap;
  countryTooltip.style.left = `${Math.max(margin, Math.min(centeredLeft, maxLeft))}px`;
  countryTooltip.style.top = `${above < margin ? anchor.bottom + gap : above}px`;
}

accountsBody.addEventListener('pointerover', showCountryTooltip);
accountsBody.addEventListener('pointerout', event => {
  if (event.target.closest('.geo-flag')) hideCountryTooltip();
});
accountsBody.addEventListener('focusin', showCountryTooltip);
accountsBody.addEventListener('focusout', hideCountryTooltip);
window.addEventListener('scroll', hideCountryTooltip, { capture: true, passive: true });
window.addEventListener('resize', hideCountryTooltip);
document.addEventListener('keydown', event => {
  if (event.key === 'Escape') hideCountryTooltip();
});

function inactiveLabel(days) {
  if (days === 0) return 'Today';
  return days === 1 ? '1 day' : `${days} days`;
}

function renderAccount(body, account) {
  const row = body.insertRow();
  const temporaryLock = Number(account.lockedUntil || 0) > Math.floor(Date.now() / 1000);
  const access = account.protected ? 'PROTECTED' : account.adminLocked ? 'LOCKED' : temporaryLock ? 'TEMP LOCK' : 'ACTIVE';
  const accessClass = account.protected ? 'good' : account.adminLocked ? 'rejected' : temporaryLock ? 'warn' : 'good';
  cell(row, account.id); cell(row, account.username, 'cell-title'); cell(row, account.email || '//'); cell(row, access, `state ${accessClass}`); cell(row, account.games); cell(row, account.covered); cell(row, account.activeSessions);
  cell(row, '', 'location-cell').append(geoLocation(account.country, account.city));
  cell(row, formatDate(Number(account.lastActiveAt) * 1000), 'account-last-active');
  cell(row, inactiveLabel(Number(account.daysInactive)), Number(account.daysInactive) > STALE_AFTER_DAYS ? 'activity-stale' : Number(account.daysInactive) > 7 ? 'activity-mid' : 'activity-fresh');
  cell(row, formatDate(account.createdAt));
  const actions=cell(row,'','accounts-actions');
  actions.append(button('Details','',()=>openAccountEditor(account.id,loadAccounts)));

}

export async function loadAccounts() {
  hideCountryTooltip();
  const body = accountsBody;
  body.replaceChildren();
  try {
    const accounts = await api('GET', '/api/admin/accounts');
    if (!accounts.length) return emptyRow(body, ACCOUNT_COLUMN_COUNT, 'No accounts.');
    const active = accounts.filter(account => Number(account.daysInactive) <= STALE_AFTER_DAYS);
    const inactive = accounts.filter(account => Number(account.daysInactive) > STALE_AFTER_DAYS);
    active.forEach(account => renderAccount(body, account));
    if (inactive.length) {
      const row = body.insertRow(); const container = cell(row, '', 'inactive-accounts-row'); container.colSpan = ACCOUNT_COLUMN_COUNT;
      const reveal = button(`Show ${inactive.length} inactive user${inactive.length === 1 ? '' : 's'} (31+ days)`, 'inactive-accounts-toggle', () => {
        row.remove(); inactive.forEach(account => renderAccount(body, account));
      });
      container.append(reveal);
    }
  } catch (error) { emptyRow(body, ACCOUNT_COLUMN_COUNT, error.message); toast(error.message, true); }
}

document.getElementById('refresh-accounts').addEventListener('click', loadAccounts);
