/** Words that mark a tool as one that changes data. Such tools are listed but can never be allowed. */
const WRITE_WORDS = new Set([
  'create', 'update', 'delete', 'write', 'send', 'post', 'put', 'patch', 'remove', 'set', 'insert', 'upsert',
  'archive', 'merge', 'add', 'edit', 'modify', 'assign', 'cancel', 'submit', 'publish', 'upload', 'import',
  'move', 'close', 'approve', 'reject', 'execute', 'run', 'trigger', 'drop', 'truncate', 'replace', 'save',
]);

/** Splits camelCase, snake_case, kebab-case, dotted and spaced names into lower-case words. */
export function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((w) => w.toLowerCase());
}

export const isWriteLike = (toolName: string): boolean => words(toolName).some((w) => WRITE_WORDS.has(w));
