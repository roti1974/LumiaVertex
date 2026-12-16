import { api } from '../api.js';
import { el } from '../dom.js';

export function skillDraftButton(path, input, message, payload) {
  const button = el('button', { type: 'button', onclick: async () => {
    button.disabled = true;
    message.hide();
    try {
      const { draft } = await api('POST', path, payload(input.value));
      message.show('AI draft ready. Review it before applying.', 'notice');
      message.node.append(el('div', {}, draft), el('button', { type: 'button', onclick: () => {
        input.value = draft;
        message.show('Draft applied to the editor. Save to publish it.', 'notice');
      } }, 'Use suggested text'));
    } catch (error) {
      message.show(error.error === 'ai_not_configured' ? 'Set the Anthropic API key in AI settings.' :
        error.error === 'usage_limit' ? 'The company AI usage limit has been reached.' : 'Could not draft the skill. Try again.');
    } finally {
      button.disabled = false;
    }
  } }, 'Draft with AI');
  return button;
}
