import { AUTOCOMPLETE_POLICY, LOOKUP_MIN_TITLE_LENGTH } from '../core/ui-policy.js';
import { platformDisplayName, platformThemeClass } from '../library/platforms.js';

const sameText = (left, right) => String(left || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase()
  === String(right || '').trim().replace(/\s+/g, ' ').toLocaleLowerCase();

export function createTitleAutocomplete({
  input, suggestionBox, warning, summary, openButton, platformInput, customPlatformInput,
  api, escapeHtml, labels, getPlatform, getEditingId, getIgdbId = () => null, openExisting, openKatalog, onExternalSelect = () => {},
}) {
  let timer = null;
  let request = null;
  let suggestions = [];
  let existingMatches = [];
  let activeSuggestion = -1;

  function close() {
    clearTimeout(timer);
    request?.abort(); request = null;
    suggestions = []; activeSuggestion = -1;
    suggestionBox.hidden = true; suggestionBox.replaceChildren();
    input.setAttribute('aria-expanded', 'false'); input.removeAttribute('aria-activedescendant');
  }

  function exactDuplicate(matches = existingMatches) {
    const editingId = Number(getEditingId() || 0); const platform = getPlatform();
    const igdbId = Number(getIgdbId() || 0);
    return matches.find(game => game.id !== editingId && sameText(game.platform, platform)
      && (igdbId ? Number(game.igdbId) === igdbId : sameText(game.title, input.value))) || null;
  }

  function updateWarning() {
    const duplicate = exactDuplicate(); warning.hidden = !duplicate;
    if (!duplicate) { delete warning.dataset.gameId; return; }
    warning.dataset.gameId = duplicate.id;
    const platform = document.createElement('span');
    platform.className = `autocomplete-platform platform-coded ${platformThemeClass(duplicate.platform)}`;
    platform.textContent = platformDisplayName(duplicate.platform);
    summary.replaceChildren(platform, document.createTextNode(` · ${labels[duplicate.ownership] || duplicate.ownership}`));
  }

  function reset() {
    close(); existingMatches = []; updateWarning();
  }

  function highlight(index, keyboard = false) {
    if (!suggestions.length) return;
    const next = (index + suggestions.length) % suggestions.length;
    if (next === activeSuggestion) return;
    const options = suggestionBox.children;
    const previous = options[activeSuggestion];
    if (previous) {
      previous.classList.remove('active');
      previous.setAttribute('aria-selected', 'false');
    }
    activeSuggestion = next;
    const active = options[next];
    active.classList.add('active');
    active.setAttribute('aria-selected', 'true');
    input.setAttribute('aria-activedescendant', active.id);
    if (!keyboard) return;
    const top = active.offsetTop;
    const bottom = top + active.offsetHeight;
    const scrollTop = suggestionBox.scrollTop;
    if (top < scrollTop) suggestionBox.scrollTop = top;
    else if (bottom > scrollTop + suggestionBox.clientHeight) {
      suggestionBox.scrollTop = bottom - suggestionBox.clientHeight;
    }
  }

  function choose(index) {
    const choice = suggestions[index];
    if (!choice) return;
    if (choice.kind === 'existing') return openExisting(choice.game.id);
    if (choice.kind === 'katalog') return openKatalog(choice.entry.slug);
    if (choice.kind === 'igdb') { close(); onExternalSelect(choice.result); return; }
    input.value = choice.title; close(); updateWarning(); input.focus();
  }

  function render(results = {}) {
    existingMatches = Array.isArray(results.existing) ? results.existing : [];
    const katalog = Array.isArray(results.catalogue) ? results.catalogue : [];
    const katalogMatches = katalog.filter(entry => !existingMatches.some(game => sameText(game.title, entry.title) && sameText(game.platform, entry.platform)));
    const remote = Array.isArray(results.suggestions) ? results.suggestions.filter(item => typeof item === 'string' ? item.trim() : item?.title).slice(0, AUTOCOMPLETE_POLICY.resultLimit) : [];
    suggestions = [
      ...existingMatches.map(game => ({ kind: 'existing', game })),
      ...katalogMatches.slice(0, AUTOCOMPLETE_POLICY.resultLimit).map(entry => ({ kind: 'katalog', entry })),
      ...remote.filter(item => !existingMatches.some(game => sameText(game.title, typeof item === 'string' ? item : item.title) && sameText(game.platform, getPlatform()))
        && !katalogMatches.some(entry => sameText(entry.title, typeof item === 'string' ? item : item.title)))
        .map(item => typeof item === 'string' ? { kind: 'remote', title: item } : { kind: 'igdb', title: item.title, result: item }),
    ];
    activeSuggestion = -1;
    suggestionBox.innerHTML = suggestions.map((choice, index) => {
      if (choice.kind === 'existing') return `<button type="button" class="existing" id="title-suggestion-${index}" role="option" aria-selected="false" data-title-suggestion="${index}"><span>${escapeHtml(choice.game.title)}<small><em class="autocomplete-platform platform-coded ${platformThemeClass(choice.game.platform)}">${escapeHtml(platformDisplayName(choice.game.platform))}</em> · ${escapeHtml(labels[choice.game.ownership] || choice.game.ownership)}</small></span><b>In library</b></button>`;
      if (choice.kind === 'katalog') return `<button type="button" class="katalog" id="title-suggestion-${index}" role="option" aria-selected="false" data-title-suggestion="${index}"><span>${escapeHtml(choice.entry.title)}<small><em class="autocomplete-platform platform-coded ${platformThemeClass(choice.entry.platform)}">${escapeHtml(platformDisplayName(choice.entry.platform))}</em>${choice.entry.pegi ? ` · PEGI ${escapeHtml(choice.entry.pegi)}` : ''}</small></span><b>Public</b></button>`;
      if (choice.kind === 'igdb') {
        const platforms = (choice.result.platforms || []).slice(0, 2).map(platform => `<em class="autocomplete-platform platform-coded ${platformThemeClass(platform)}">${escapeHtml(platformDisplayName(platform))}</em>`).join(' · ');
        const details = [choice.result.releaseYear ? escapeHtml(choice.result.releaseYear) : '', platforms].filter(Boolean).join(' · ');
        return `<button type="button" class="igdb" id="title-suggestion-${index}" role="option" aria-selected="false" data-title-suggestion="${index}"><span>${escapeHtml(choice.title)}<small>${details}</small></span><b>IGDB</b></button>`;
      }
      return `<button type="button" id="title-suggestion-${index}" role="option" aria-selected="false" data-title-suggestion="${index}"><span>${escapeHtml(choice.title)}</span><small>SteamGridDB</small></button>`;
    }).join('');
    suggestionBox.hidden = suggestions.length === 0;
    input.setAttribute('aria-expanded', String(suggestions.length > 0));
    updateWarning();
  }

  input.addEventListener('input', () => {
    clearTimeout(timer); request?.abort(); request = null; render({});
    const query = input.value.trim();
    if (query.length < AUTOCOMPLETE_POLICY.queryMinLength) return;
    timer = setTimeout(async () => {
      const controller = new AbortController(); request = controller;
      try {
        const local = await api(`/api/titles/autocomplete?local=1&q=${encodeURIComponent(query)}`, { signal: controller.signal });
        if (!controller.signal.aborted && input.value.trim() === query) render(local);
        const results = await api(`/api/titles/autocomplete?q=${encodeURIComponent(query)}`, { signal: controller.signal });
        if (!controller.signal.aborted && input.value.trim() === query) render(results);
      } catch {}
      finally { if (request === controller) request = null; }
    }, AUTOCOMPLETE_POLICY.debounceMs);
  });
  platformInput.addEventListener('change', updateWarning);
  customPlatformInput.addEventListener('input', updateWarning);
  input.addEventListener('keydown', event => {
    if (suggestionBox.hidden || !suggestions.length) return;
    if (event.key === 'ArrowDown') { event.preventDefault(); highlight(activeSuggestion + 1, true); }
    else if (event.key === 'ArrowUp') { event.preventDefault(); highlight(activeSuggestion < 0 ? suggestions.length - 1 : activeSuggestion - 1, true); }
    else if (event.key === 'Enter') { event.preventDefault(); choose(activeSuggestion >= 0 ? activeSuggestion : 0); }
    else if (event.key === 'Escape') { event.preventDefault(); close(); }
  });
  input.addEventListener('blur', () => setTimeout(() => {
    if (!suggestionBox.matches(':hover')) close();
  }, AUTOCOMPLETE_POLICY.blurDelayMs));
  suggestionBox.addEventListener('pointerdown', event => event.preventDefault());
  suggestionBox.addEventListener('pointermove', event => {
    const option = event.target.closest('[data-title-suggestion]');
    if (option) highlight(Number(option.dataset.titleSuggestion));
  });
  suggestionBox.addEventListener('click', event => {
    const option = event.target.closest('[data-title-suggestion]');
    if (option) choose(Number(option.dataset.titleSuggestion));
  });
  openButton.addEventListener('click', () => openExisting(Number(warning.dataset.gameId)));

  async function duplicateBeforeSave() {
    const title = input.value.trim();
    if (title.length < LOOKUP_MIN_TITLE_LENGTH) return null;
    try {
      const igdbId = Number(getIgdbId() || 0);
      const result = await api(`/api/titles/autocomplete?exact=1&q=${encodeURIComponent(title)}&platform=${encodeURIComponent(getPlatform())}${igdbId ? `&igdbId=${igdbId}` : ''}`);
      existingMatches = Array.isArray(result.existing) ? result.existing : [];
      updateWarning(); return exactDuplicate();
    } catch { return null; }
  }

  return { close, reset, updateWarning, duplicateBeforeSave };
}
