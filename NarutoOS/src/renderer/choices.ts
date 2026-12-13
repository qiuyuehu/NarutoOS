const choiceIds = ['theme-select', 'quality-select', 'cn-entry-select', 'flash-select', 'language-select'] as const;
const sourceClass = 'book-source-hidden';
let isBound = false;

function sourceSelect(id: typeof choiceIds[number]) {
  return document.getElementById(id) as HTMLSelectElement | null;
}

function optionLabel(option: HTMLOptionElement) {
  return option.textContent?.trim() || option.value;
}

function getOrCreateGroup(select: HTMLSelectElement) {
  const existing = document.querySelector<HTMLElement>(`.book-options[data-for="${select.id}"]`);
  if (existing) return existing;
  const group = document.createElement('fieldset');
  group.className = 'book-options';
  group.dataset.for = select.id;
  group.setAttribute('role', 'radiogroup');
  const row = select.closest('.row');
  const sourceLabel = row?.querySelector<HTMLElement>(`label[for="${select.id}"]`);
  if (sourceLabel) {
    if (!sourceLabel.id) sourceLabel.id = `${select.id}-label`;
    group.setAttribute('aria-labelledby', sourceLabel.getAttribute('aria-labelledby') || sourceLabel.id);
  } else {
    const labelledBy = select.getAttribute('aria-labelledby');
    if (labelledBy) group.setAttribute('aria-labelledby', labelledBy);
    else group.setAttribute('aria-label', select.id);
  }
  group.append(document.createElement('legend'));
  select.after(group);
  select.classList.add(sourceClass);
  select.tabIndex = -1;
  select.setAttribute('aria-hidden', 'true');
  return group;
}

function buildGroup(select: HTMLSelectElement) {
  const group = getOrCreateGroup(select);
  if (group.dataset.signature === JSON.stringify(Array.from(select.options, option => [option.value, optionLabel(option)]))) return group;
  const signature = JSON.stringify(Array.from(select.options, option => [option.value, optionLabel(option)]));
  group.dataset.signature = signature;
  const legend = group.querySelector('legend');
  group.replaceChildren(legend ?? document.createElement('legend'));
  const name = `book-${select.id}`;
  for (const option of Array.from(select.options)) {
    const label = document.createElement('label');
    label.className = 'book-option';
    const radio = document.createElement('input');
    radio.type = 'radio';
    radio.name = name;
    radio.value = option.value;
    radio.dataset.source = select.id;
    radio.disabled = option.disabled || select.disabled;
    radio.checked = select.value === option.value;
    radio.setAttribute('aria-label', optionLabel(option));
    const face = document.createElement('span');
    face.textContent = optionLabel(option);
    if (select.id === 'theme-select') {
      const landscape = (id: string) => '<svg aria-hidden="true" class="' + id + '"><use href="#' + id + '" width="100%" height="100%"/></svg>';
      face.innerHTML = option.value === 'system' ? landscape('day') + landscape('moonrise') :
        landscape(option.value === 'dark' ? 'dusk' : 'day');
      face.classList.add('theme-scene');
      face.dataset.value = option.value;
      face.setAttribute('aria-hidden', 'true');
      const caption = document.createElement('span');
      caption.className = 'theme-caption';
      const check = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      check.classList.add('theme-check');
      check.setAttribute('viewBox', '0 0 24 24');
      check.setAttribute('aria-hidden', 'true');
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', 'm5 12 4 4L19 6');
      check.append(path);
      caption.append(check, document.createTextNode(optionLabel(option)));
      label.append(radio, face, caption);
    } else {
      label.append(radio, face);
    }
    group.append(label);
  }
  return group;
}

/** Bind the slanted native-radio views to the renderer's existing selects once. */
export function bindChoices() {
  if (isBound) return;
  isBound = true;
  for (const id of choiceIds) {
    const select = sourceSelect(id);
    if (!select) continue;
    const group = buildGroup(select);
    group.addEventListener('change', event => {
      const target = event.target;
      if (!(target instanceof HTMLInputElement) || target.type !== 'radio' || target.dataset.source !== id || !target.checked) return;
      if (select.value !== target.value) {
        select.value = target.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      renderChoices();
    });
  }
  renderChoices();
}

/** Mirror values and temporary disabled state set by the formal app renderer. */
export function renderChoices() {
  for (const id of choiceIds) {
    const select = sourceSelect(id);
    if (!select) continue;
    const group = buildGroup(select);
    if (!group) continue;
    group.setAttribute('aria-disabled', String(select.disabled));
    for (const radio of group.querySelectorAll<HTMLInputElement>('input[type="radio"]')) {
      radio.checked = radio.value === select.value;
      radio.disabled = select.disabled || !!Array.from(select.options).find(option=>option.value===radio.value)?.disabled;
    }
  }
}
