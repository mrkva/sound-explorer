/**
 * Tag suggestions for the metadata form's Tags field: tags used before (kept
 * in this browser's or app's local storage) are offered while typing.
 *
 * SOURCE OF TRUTH: shared/js/tag-suggest.js (synced into both apps by scripts/sync-shared.mjs).
 */

const KEY = 'fre-tags';
const MAX_TAGS = 200;

export function loadTagHistory() {
  try {
    const list = JSON.parse(localStorage.getItem(KEY) || '[]');
    return Array.isArray(list) ? list.filter(t => typeof t === 'string') : [];
  } catch { return []; }
}

/** Remember the tags of a comma-separated field, newest first. */
export function rememberTags(tagsStr) {
  const tags = String(tagsStr || '').split(',').map(t => t.trim().toLowerCase()).filter(Boolean);
  if (tags.length === 0) return;
  const set = new Set(tags);
  for (const t of loadTagHistory()) set.add(t);
  try { localStorage.setItem(KEY, JSON.stringify([...set].slice(0, MAX_TAGS))); } catch { /* storage full or blocked */ }
}

/** Attach the suggestion list to a comma-separated tags input. */
export function initTagSuggestions(input) {
  input.setAttribute('autocomplete', 'off');
  const box = document.createElement('div');
  box.className = 'tag-suggest';
  box.setAttribute('role', 'listbox');
  box.hidden = true;
  document.body.appendChild(box);
  let active = -1;

  const close = () => { box.hidden = true; active = -1; };
  const accept = (tag) => {
    const val = input.value;
    const lastComma = val.lastIndexOf(',');
    input.value = (lastComma >= 0 ? val.slice(0, lastComma + 1) + ' ' : '') + tag + ', ';
    close();
    input.focus();
    input.dispatchEvent(new Event('change', { bubbles: true }));
  };
  const setActive = (i) => {
    active = i;
    [...box.children].forEach((el, n) => el.classList.toggle('active', n === i));
  };
  const update = () => {
    const val = input.value;
    const current = val.slice(val.lastIndexOf(',') + 1).trim().toLowerCase();
    if (!current) return close();
    const existing = new Set(val.split(',').map(t => t.trim().toLowerCase()).filter(Boolean));
    const matches = loadTagHistory().filter(t => t.startsWith(current) && !existing.has(t)).slice(0, 8);
    if (matches.length === 0) return close();
    box.textContent = '';
    for (const tag of matches) {
      const item = document.createElement('div');
      item.className = 'tag-suggest-item';
      item.setAttribute('role', 'option');
      item.textContent = tag;
      // mousedown, so the field does not lose focus before the tag is taken
      item.addEventListener('mousedown', (e) => { e.preventDefault(); accept(tag); });
      box.appendChild(item);
    }
    const r = input.getBoundingClientRect();
    box.style.left = `${r.left}px`;
    box.style.top = `${r.bottom}px`;
    box.style.width = `${r.width}px`;
    box.hidden = false;
    active = -1;
  };

  input.addEventListener('input', update);
  input.addEventListener('keydown', (e) => {
    if (box.hidden || box.children.length === 0) return;
    if (e.key === 'ArrowDown') { e.preventDefault(); setActive(Math.min(active + 1, box.children.length - 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setActive(Math.max(active - 1, 0)); }
    else if ((e.key === 'Tab' || e.key === 'Enter') && active >= 0) { e.preventDefault(); accept(box.children[active].textContent); }
    else if (e.key === 'Escape') { e.stopPropagation(); close(); }
  });
  input.addEventListener('blur', close);
  window.addEventListener('resize', close);
  window.addEventListener('scroll', (e) => { if (e.target !== box) close(); }, true);
}
