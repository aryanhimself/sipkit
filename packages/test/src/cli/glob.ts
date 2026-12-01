/**
 * File patterns for the CLI: plain paths, folders (every flow file inside) and simple globs
 * (`*`, `**`, `?`, `{a,b}`). Self-contained, so it behaves the same on every Node version.
 */

import { readdirSync, statSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';

export const FLOW_EXTENSIONS = ['.yaml', '.yml', '.json'] as const;

const MAGIC = /[*?{[]/;

/** Expand patterns to sorted, de-duplicated file paths (relative to `cwd` when inside it). Throws when one matches nothing. */
export function expandPatterns(patterns: readonly string[], cwd: string = process.cwd()): string[] {
  const out = new Set<string>();
  for (const pattern of patterns) {
    const found = expandPattern(pattern, cwd);
    if (!found.length) {
      throw new Error(MAGIC.test(pattern) ? `No files match "${pattern}"` : `File not found: ${pattern}`);
    }
    for (const f of found) out.add(display(f, cwd));
  }
  return [...out];
}

function expandPattern(pattern: string, cwd: string): string[] {
  const norm = pattern.split(sep).join('/');
  if (!MAGIC.test(norm)) {
    const abs = resolve(cwd, pattern);
    const st = statOrNull(abs);
    if (!st) return [];
    if (st.isDirectory()) return walk(abs, () => true).filter(isFlowFile).sort();
    return [abs];
  }
  // Static prefix (no magic) is the folder to walk; the rest becomes a regular expression.
  const parts = norm.split('/');
  const firstMagic = parts.findIndex((p) => MAGIC.test(p));
  const baseParts = parts.slice(0, firstMagic);
  const base = baseParts.length === 0 ? cwd : resolve(cwd, baseParts.join('/') || '/');
  const rest = parts.slice(firstMagic).join('/');
  const re = globToRegExp(rest);
  const showHidden = /(^|\/)\./.test(rest);
  if (!statOrNull(base)?.isDirectory()) return [];
  return walk(base, (name) => (showHidden || !name.startsWith('.')) && name !== 'node_modules')
    .filter((file) => re.test(relative(base, file).split(sep).join('/')))
    .sort();
}

/** `**` crosses folders, `*` and `?` stay within one, `{a,b}` is a choice. */
export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === '*') {
      if (glob[i + 1] === '*') {
        const slash = glob[i + 2] === '/';
        re += slash ? '(?:.*/)?' : '.*';
        i += slash ? 2 : 1;
      } else re += '[^/]*';
    } else if (c === '?') re += '[^/]';
    else if (c === '{') {
      const end = glob.indexOf('}', i);
      if (end < 0) re += '\\{';
      else {
        re += `(?:${glob
          .slice(i + 1, end)
          .split(',')
          .map((alt) => alt.replace(/[.+^${}()|[\]\\*?]/g, '\\$&'))
          .join('|')})`;
        i = end;
      }
    } else if (c === '[') {
      const end = glob.indexOf(']', i);
      if (end < 0) re += '\\[';
      else {
        re += `[${glob.slice(i + 1, end).replace(/^!/, '^').replace(/\\/g, '\\\\')}]`;
        i = end;
      }
    } else re += c.replace(/[.+^${}()|\\]/g, '\\$&');
  }
  return new RegExp(`^${re}$`);
}

function walk(dir: string, keep: (name: string) => boolean): string[] {
  const out: string[] = [];
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (!keep(entry.name)) continue;
    const p = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(p, keep));
    else if (entry.isFile() || (entry.isSymbolicLink() && statOrNull(p)?.isFile())) out.push(p);
  }
  return out;
}

function isFlowFile(p: string): boolean {
  return FLOW_EXTENSIONS.some((ext) => p.toLowerCase().endsWith(ext));
}

function statOrNull(p: string) {
  try {
    return statSync(p);
  } catch {
    return null;
  }
}

function display(abs: string, cwd: string): string {
  const rel = relative(cwd, abs);
  return rel && !rel.startsWith('..') && !isAbsolute(rel) ? rel : abs;
}
