// SPDX-License-Identifier: Apache-2.0
// Only explicitly pinned, locally reviewed archives. No npm lifecycle scripts.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync, rmSync, mkdtempSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest } from '../../../src/json.mjs';

export async function packed(name, file, sha) {
  const raw = readFileSync(file);
  assert.equal(digest(raw), sha, name + ' archive hash mismatch');
  const dir = mkdtempSync(join(import.meta.dirname, 'node_modules', '.isi8-'));
  try {
    execFileSync('tar', ['-xzf', '-', '-C', dir, 'package/package.json',
      name === '@bsv/wallet-toolbox-client' ? 'package/out' : 'package/dist'], { input: raw });
    const manifest = JSON.parse(readFileSync(join(dir, 'package/package.json')));
    assert.equal(manifest.name, name);
    const entry = manifest.exports['.'].import;
    const js = typeof entry === 'string' ? entry : entry.default;
    assert.ok(['./dist/index.js', './dist/index.mjs', './out/index.client.mjs'].includes(js));
    const url = pathToFileURL(join(dir, 'package', js)).href;
    const api = await import(url);
    return { api, url, pin: { name, version: manifest.version, sha256: sha, mode: 'archive' } };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
