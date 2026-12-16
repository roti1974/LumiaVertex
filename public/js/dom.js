// Safe DOM building. Data only ever reaches the page as text nodes or attribute values, never as HTML.

/**
 * el('button', { class: 'primary', onclick: fn, disabled: true }, 'Save')
 * - children: strings/numbers become text nodes; null/false/undefined are skipped; arrays are flattened.
 * - attrs: functions on keys starting with "on" become event listeners; true sets an empty attribute;
 *   false/null/undefined are skipped; everything else goes through setAttribute.
 */
export function el(tag, attrs, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs ?? {})) {
    if (v === false || v === null || v === undefined) continue;
    if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
    else if (k === 'value') continue; // set after children, so a <select> already has its options
    else node.setAttribute(k, v === true ? '' : String(v));
  }
  append(node, children);
  const value = attrs && attrs.value;
  if (value !== undefined && value !== null && value !== false) {
    if ('value' in node) node.value = String(value);
    else node.setAttribute('value', String(value));
  }
  return node;
}

function append(node, children) {
  for (const c of children) {
    if (c === null || c === undefined || c === false) continue;
    if (Array.isArray(c)) append(node, c);
    else if (c instanceof Node) node.appendChild(c);
    else node.appendChild(document.createTextNode(String(c)));
  }
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/** A labelled form field. `input` is the control element. */
export function field(label, input, hint) {
  return el('label', { class: 'field' }, el('span', { class: 'field-label' }, label), input, hint ? el('span', { class: 'hint' }, hint) : null);
}

/** A message area that pages reuse for errors and notices. */
export function messageBox() {
  const box = el('p', { class: 'message', role: 'status', hidden: true });
  return {
    node: box,
    show(text, kind = 'error') {
      box.textContent = text;
      box.className = `message ${kind}`;
      box.hidden = false;
    },
    hide() {
      box.hidden = true;
      box.textContent = '';
    },
  };
}

export function formatDate(v) {
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString();
}
