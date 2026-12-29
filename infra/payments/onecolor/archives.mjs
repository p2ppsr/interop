// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Pinned archive-only extension to the component run.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { readFileSync } from 'node:fs';
import { packed } from './packages.mjs';
import { published } from './verify.mjs';

export async function archives(args) {
  const pins = [];
  const routes = new Map();
  let requests = 0;
  globalThis.fetch = async () => { requests++; throw Error('Network disabled'); };
  const options = new Map();
  assert.equal(args.length, 9);
  while (args.length) options.set(args.shift(), [args.shift(), args.shift()]);
  assert.deepEqual([...options.keys()].sort(), ['--color', '--tarball', '--toolbox']);
  registerHooks({ resolve(name, context, next) {
    // Native SDK objects must cross the wallet boundary within one module instance.
    if (name === '@bsv/sdk' || name.startsWith('@bsv/sdk/') || name === '@bsv/templates') {
      return next(name, { ...context, parentURL: import.meta.url });
    }
    return routes.has(name) ? { url: routes.get(name), shortCircuit: true } : next(name, context);
  } });
  for (const [key, name] of [['--toolbox', '@bsv/wallet-toolbox-client'], ['--color', '@bsv/color-permission-module'], ['--tarball', '@bsv/overlay-topics']]) {
    const { pin, url } = await packed(name, ...options.get(key));
    pins.push(pin);
    routes.set(name, url);
  }
  for (const name of ['@bsv/sdk', '@bsv/templates']) {
    const expected = published(name);
    const manifest = JSON.parse(readFileSync(new URL('node_modules/' + name + '/package.json', import.meta.url)));
    assert.equal(manifest.name, name);
    assert.equal(manifest.version, expected.version);
    pins.push(expected);
  }
  return { pins, externalRequests: () => requests };
}
