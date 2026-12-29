// SPDX-License-Identifier: Apache-2.0
// Load both products in independent dependency trees. Match checked-out
// application files byte for byte. The upgrade lane resolves the same source
// against the pinned lab dependencies in a separate process.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { registerHooks, stripTypeScriptTypes } from 'node:module';
import { isAbsolute, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, parseJson } from '../../../src/json.mjs';
import { safeRelative } from '../../../src/core.mjs';

// Pin local adapters without committing a private checkout, source path or
// revision. The empty manifest is permitted only for synthetic verifier tests.
const file = process.env.ISI8_ADAPTERS;
export const pins = file ? parseJson(readFileSync(file)) : { left: {}, right: {} };

export function requirePair() {
  assert.ok(file, 'Set ISI8_ADAPTERS to a reviewed, local JSON manifest');
  assert.deepEqual(Object.keys(pins).sort(), ['left', 'right']);
  for (const pin of Object.values(pins)) {
    assert.match(pin.revision, /^[a-f0-9]{40}$/);
    assert.match(pin.lock, /^[a-f0-9]{64}$/);
    assert.ok(Array.isArray(pin.inputs));
    if (pin.recovery) {
      assert.ok(isAbsolute(pin.recovery.path));
      assert.ok(Array.isArray(pin.recovery.imports));
      assert.match(pin.recovery.sha256, /^[a-f0-9]{64}$/);
      for (const path of pin.recovery.imports) safeRelative(path);
    }
    for (const path of [pin.actions, pin.invoice, pin.chain, ...pin.inputs]) safeRelative(path);
    for (const field of ['sdk', 'color']) assert.match(pin[field], /^\d+\.\d+\.\d+$/);
  }
}

export const upgraded = {
  sdk: '4.4.0', color: '0.4.0', epic: '0.1.2', templates: '2.5.0', toolbox: '3.0.2'
};

export async function load(name, dir, upgrade = false) {
  const root = resolve(dir);
  requirePair();
  const pin = pins[name];
  assert.equal(digest(readFileSync(join(root, 'package-lock.json'))), pin.lock);
  const pkg = join(upgrade ? import.meta.dirname : root, 'node_modules/@bsv');
  const versions = upgrade ? upgraded : pin;
  for (const [dep, version] of Object.entries({
    sdk: versions.sdk, 'color-permission-module': versions.color,
    templates: versions.templates ?? '2.4.0', epic: versions.epic ?? '0.1.0',
    'wallet-toolbox-client': versions.toolbox ?? '2.18.2'
  })) {
    const data = JSON.parse(readFileSync(join(pkg, dep, 'package.json')));
    assert.equal(data.version, version, name + ' ' + dep);
  }
  const files = [pin.actions, pin.invoice, pin.chain, ...pin.inputs, ...(pin.recovery?.imports ?? [])];
  const modules = new Map();
  for (const file of files) {
    const bytes = execFileSync('git', ['-C', root, 'show', pin.revision + ':' + file]);
    assert.deepEqual(bytes, readFileSync(join(root, file)), 'Unexpected source ' + file);
    modules.set(pathToFileURL(join(root, file)).href, bytes.toString());
  }
  if (pin.recovery) {
    const bytes = readFileSync(pin.recovery.path);
    assert.equal(digest(bytes), pin.recovery.sha256, 'Unexpected local recovery adapter');
    modules.set(pathToFileURL(pin.recovery.path).href, bytes.toString());
  }
  // Resolve the bundler's extensionless relative TS imports with Node.
  const hook = registerHooks({
    resolve(specifier, context, next) {
      if (upgrade && modules.has(context.parentURL) && specifier.startsWith('@bsv/')) {
        return next(specifier, { ...context, parentURL: import.meta.url });
      }
      if (modules.has(context.parentURL) && specifier.startsWith('.')) {
        const url = new URL(specifier, context.parentURL).href + '.ts';
        if (modules.has(url)) return { shortCircuit: true, url };
      }
      return next(specifier, context);
    },
    load(url, context, next) {
      if (!modules.has(url)) return next(url, context);
      const code = modules.get(url);
      return { shortCircuit: true, format: 'module',
        source: url.endsWith('.ts') ? stripTypeScriptTypes(code, { mode: 'transform' }) : code };
    }
  });
  try {
    const from = path => import(pathToFileURL(join(root, path)));
    const lib = path => import(pathToFileURL(join(pkg, path)));
    return {
      name, actions: await from(pin.actions), epic: await from(pin.invoice),
      chain: await from(pin.chain),
      recovery: pin.recovery && await import(pathToFileURL(pin.recovery.path)),
      recoveryImports: Object.fromEntries(await Promise.all((pin.recovery?.imports ?? [])
        .map(async path => [path, await from(path)]))),
      sdk: await lib('sdk/dist/esm/mod.js'), cpm: await lib('color-permission-module/dist/index.mjs'),
      templates: await lib('templates/dist/mod.js'), protocol: await lib('epic/dist/protocol/index.js'),
      core: await lib('epic/dist/core/index.js'), profiles: await lib('epic/dist/profiles/index.js')
    };
  } finally {
    hook.deregister();
  }
}
