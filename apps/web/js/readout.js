/**
 * A time readout that can be typed into: click it (or call `edit()`), type a
 * time, Enter. Escape or an unchanged value leaves things as they were.
 *
 * SOURCE OF TRUTH: shared/js/readout.js (synced into both apps by scripts/sync-shared.mjs).
 *
 * @param {HTMLButtonElement} button  The readout; its text keeps being updated by the app.
 * @param {object} opts
 * @param {() => string} [opts.text]         Text to start editing from (default: the button's text).
 * @param {string} [opts.placeholder]
 * @param {() => boolean} [opts.canEdit]     Return false to ignore the click (no session, no clock…).
 * @param {(value: string) => void} opts.commit
 */
export function editableReadout(button, { text, placeholder = '', canEdit, commit }) {
  let input = null;

  const edit = () => {
    if (input || (canEdit && !canEdit())) return;
    const before = text ? text() : button.textContent.trim();
    input = document.createElement('input');
    input.type = 'text';
    input.className = button.className;
    input.value = before;
    input.placeholder = placeholder;
    input.spellcheck = false;
    input.autocomplete = 'off';
    input.setAttribute('aria-label', button.title || 'Time');

    // Replacing a focused element fires blur from inside the replace call, so
    // every exit path goes through finish() and only the first one counts.
    let finished = false;
    const finish = (apply) => {
      if (finished) return;
      finished = true;
      const value = input.value.trim();
      input.replaceWith(button);
      input = null;
      if (apply && value && value !== before) commit(value);
    };

    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') { e.preventDefault(); finish(true); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    });
    input.addEventListener('blur', () => finish(true));

    button.replaceWith(input);
    input.focus();
    input.select();
  };

  button.addEventListener('click', edit);
  return { edit };
}
