import { api } from '../../api.js';
import { el, field, messageBox } from '../../dom.js';

export async function render(root) {
  const msg = messageBox();
  const settings = await api('GET', '/console/ai-settings');
  const keyStatus = el('p', { class: 'key-status' });
  const showKey = (last4) => {
    keyStatus.textContent = last4 ? `API key: •••• ${last4}` : 'No API key saved.';
    removeBtn.hidden = !last4;
  };

  const keyInput = el('input', { name: 'apiKey', type: 'password', autocomplete: 'off', minlength: '8', required: true });
  const removeBtn = el('button', {
    type: 'button',
    class: 'danger',
    onclick: async () => {
      if (!window.confirm('Remove the API key? AI features stop working until a new key is saved.')) return;
      try {
        await api('DELETE', '/console/ai-settings/api-key');
        showKey(null);
        msg.show('API key removed.', 'notice');
      } catch {
        msg.show('Could not remove the key.');
      }
    },
  }, 'Remove key');

  const keyForm = el('form', {
    class: 'inline-form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.hide();
      const value = keyInput.value;
      keyInput.value = ''; // the full key never stays on the page
      try {
        const r = await api('PUT', '/console/ai-settings/api-key', { apiKey: value });
        showKey(r.apiKeyLast4);
        msg.show('API key saved.', 'notice');
      } catch {
        msg.show('Could not save the key.');
      }
    },
  }, field('Replace API key', keyInput, 'Pasted once and stored encrypted. Only the last 4 characters are shown afterwards.'), el('button', { type: 'submit', class: 'primary' }, 'Save key'));

  const modelInput = el('input', { name: 'defaultModel', value: settings.defaultModel, pattern: '[a-z0-9.-]+', maxlength: '100', required: true });
  const modelForm = el('form', {
    class: 'inline-form',
    onsubmit: async (ev) => {
      ev.preventDefault();
      msg.hide();
      try {
        await api('PUT', '/console/ai-settings/default-model', { model: modelInput.value.trim() });
        msg.show('Default model saved.', 'notice');
      } catch {
        msg.show('Could not save the model. Use lowercase letters, digits, dots and dashes.');
      }
    },
  }, field('Default model', modelInput), el('button', { type: 'submit' }, 'Save model'));

  root.append(
    el('h1', {}, 'AI settings'),
    msg.node,
    el('section', { class: 'panel' }, el('h2', {}, 'Anthropic API key'), keyStatus, keyForm, removeBtn),
    el('section', { class: 'panel' }, el('h2', {}, 'Model'), modelForm),
  );
  showKey(settings.apiKeyLast4);
}
