// Pulls named top-level function declarations (string/comment-aware brace
// matching; does not understand regex literals containing quotes or braces) out of index.html's inline
// <script> and evaluates them in an isolated vm context, so the front-end
// indicator / strategy logic can be unit-tested without a browser and without
// changing production code.
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');

function extract(name) {
  const m = new RegExp(`(^|\\n)function ${name}\\s*\\(`).exec(html);
  if (!m) throw new Error(`function ${name} not found in index.html`);
  const start = m.index + m[1].length;
  let i = html.indexOf('{', start), depth = 0, quote = null;
  for (; i < html.length; i++) {
    const ch = html[i];
    if (quote) {
      if (ch === '\\') { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '/' && html[i + 1] === '/') { i = html.indexOf('\n', i); continue; }
    if (ch === '/' && html[i + 1] === '*') { i = html.indexOf('*/', i) + 1; continue; }
    if (ch === '"' || ch === "'" || ch === '`') { quote = ch; continue; }
    if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return html.slice(start, i + 1);
  }
  throw new Error(`unbalanced braces in ${name}`);
}

export function loadIndexFunctions(names, globals = {}) {
  const ctx = vm.createContext({ Math, Number, Date, JSON, ...globals });
  vm.runInContext(names.map(extract).join('\n\n'), ctx, { filename: 'index.html' });
  return Object.fromEntries(names.map((n) => [n, ctx[n]]).concat([['ctx', ctx]]));
}
