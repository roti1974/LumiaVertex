import { verifyScreen } from './code.js';

export async function render(root, ctx) {
  verifyScreen(root, ctx, {
    title: 'Authenticator code',
    label: 'Authenticator code',
    hint: 'Enter the 6-digit code shown in your authenticator app.',
  });
}
