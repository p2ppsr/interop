// SPDX-License-Identifier: Apache-2.0
// Pin the package set independently of the archives and observed trial results.
import { published } from './verify.mjs';

function archive(name, version, sha256) {
  return { name: '@bsv/' + name, version, sha256, mode: 'archive' };
}

export const client = archive('wallet-toolbox-client', '3.1.0',
  '3b86022a6e3786ee8e2569ede5a7d4fb79abcf6fad9499ac2974f31709e470ae');
export const color = archive('color-permission-module', '0.4.1',
  '30b632f1d862ec5e83716a40aecf247d4b6e7f19a16a5090df706ae40d8e0270');
export const topics = archive('overlay-topics', '2.1.0',
  '6ee8e1c7ddcab6bc171c813111bd456de8d373476df8a6879d7cfcdaf1da500d');
export const epic = archive('epic', '0.1.2',
  'ce3ede09098dffe49b2c899d92097553d17047743c26aeaf3628189fd269d668');
export const pins = [client, color, topics, published('@bsv/sdk'), published('@bsv/templates')];
