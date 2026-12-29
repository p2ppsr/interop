// SPDX-License-Identifier: Apache-2.0
import { writeFileSync } from 'node:fs';
import { seal, verifyExtra } from './verify-extra.mjs';
import { archives } from './archives.mjs';

const [destination, ...args] = process.argv.slice(2);
const { pins, externalRequests } = await archives(args);
const { exercise } = await import('./profiles.mjs');
const trials = [await exercise(), await exercise()];
const receipt = seal('profiles', pins, trials, externalRequests());
const result = verifyExtra(receipt);
writeFileSync(destination, JSON.stringify(receipt, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
console.log(result);
