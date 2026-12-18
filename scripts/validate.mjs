#!/usr/bin/env node
/**
 * Validates the extension manifest and every contributed theme.
 *
 * - package.json must be strict JSON.
 * - Theme files are JSONC (VS Code permits comments and trailing commas); they
 *   are parsed with jsonc-parser exactly the way VS Code reads them.
 * - Checks theme structure (name/tokenColors) and that every `include` chain
 *   resolves to a file that exists inside themes/.
 */
import { readdirSync, readFileSync, realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const themesDir = realpathSync(join(root, 'themes'));

function themeFile(base, path) {
  if (typeof path !== 'string' || !path.trim() || isAbsolute(path)) {
    throw new Error(`Expected a relative theme path in ${base}, received ${JSON.stringify(path)}`);
  }
  const file = realpathSync(resolve(base, path));
  const rel = relative(themesDir, file);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
    throw new Error(`Theme path leaves themes/: ${path}`);
  }
  return file;
}
const { parseTree, findNodeAtLocation, getNodeValue, printParseErrorCode } =
  require('jsonc-parser');

const readText = (abs) => readFileSync(abs, 'utf8');

// Parse a JSONC document; throws on any syntax error, returns the AST root.
function parseJsonc(text, label) {
  const errors = [];
  const node = parseTree(text, errors, { allowTrailingComma: true });
  if (errors.length > 0) {
    throw new Error(`${label}: ${printParseErrorCode(errors[0].error)} (offset ${errors[0].offset})`);
  }
  if (node?.type !== 'object') throw new Error(`${label}: expected a JSON object`);
  return node;
}

const at = (node, path) => {
  const found = findNodeAtLocation(node, path);
  return found === undefined ? undefined : getNodeValue(found);
};

// 1. Manifest.
const pkg = JSON.parse(readText(join(root, 'package.json')));
for (const key of ['name', 'version', 'publisher', 'engines', 'contributes']) {
  if (!(key in pkg)) throw new Error(`package.json is missing "${key}"`);
}
console.log('\u2713 valid JSON   package.json');

const themes = pkg.contributes?.themes;
if (!Array.isArray(themes) || themes.length === 0) {
  throw new Error('package.json contributes no themes');
}

// Validate shared files once, including ones reached from multiple themes.
const cache = new Map();
function load(file) {
  if (!cache.has(file)) cache.set(file, parseJsonc(readText(file), file));
  return cache.get(file);
}

// 2. Every theme file must be valid JSONC.
const themeFiles = readdirSync(themesDir).filter((f) => f.endsWith('.json'));
for (const f of themeFiles) {
  load(themeFile(themesDir, f));
}
console.log(`\u2713 valid JSONC  ${themeFiles.length}/${themeFiles.length} theme files`);

// 3. Structure + include-chain resolution per contributed theme.
for (const theme of themes) {
  let abs = themeFile(root, theme.path);
  const node = load(abs);
  const name = at(node, ['name']);
  if (typeof name !== 'string') throw new Error(`${theme.path} is missing "name"`);

  const tokenColors = at(node, ['tokenColors']);
  if (!Array.isArray(tokenColors)) throw new Error(`${theme.path} is missing a "tokenColors" array`);
  for (const [i, tc] of tokenColors.entries()) {
    if (!tc || typeof tc !== 'object' || !('scope' in tc)) {
      throw new Error(`${theme.path} tokenColors[${i}] missing "scope"`);
    }
    if (!tc.settings || typeof tc.settings !== 'object') {
      throw new Error(`${theme.path} tokenColors[${i}] missing "settings"`);
    }
  }

  // Walk the include chain relative to the including file's directory.
  const seen = new Set();
  for (;;) {
    if (seen.has(abs)) throw new Error(`circular include chain at "${abs}"`);
    seen.add(abs);
    const current = load(abs);
    const include = at(current, ['include']);
    if (include === undefined) break;
    abs = themeFile(dirname(abs), include);
  }
  console.log(`\u2713 theme "${name}" (${theme.path})`);
}

console.log('All checks passed.');
