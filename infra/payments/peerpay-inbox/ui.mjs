// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Execute trusted PeerPay sources with the installed React, SDK and client.
import { createRequire } from 'node:module';
import { join, posix } from 'node:path';
import { existsSync, readFileSync } from 'node:fs';
import ts from 'typescript';
import { JSDOM } from 'jsdom';
import { digest } from '../../../src/json.mjs';

const { window } = new JSDOM('<main></main>', { url: 'https://inbox.invalid/', pretendToBeVisual: true });
for (const name of ['window', 'document', 'localStorage', 'HTMLElement', 'Node', 'Element', 'DocumentFragment']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
}

export function application(dir) {
  const dependency = createRequire(join(dir, 'package.json'));
  const React = dependency('react');
  const { createRoot } = dependency('react-dom/client');
  const compiled = new Map();
  const hashes = { lock: digest(readFileSync(join(dir, 'package-lock.json'))) };
  const versions = Object.fromEntries(['react', 'react-dom', '@mui/material', '@bsv/message-box-client',
    '@bsv/sdk', '@bsv/authsocket-client'].map(name => [name, JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json'))).version]));
  const { PeerPayClient } = dependency('@bsv/message-box-client');
  const { packages } = JSON.parse(readFileSync(join(dir, 'package-lock.json')));
  const integrity = Object.fromEntries(Object.keys(versions).map(name => {
    const { version, integrity } = packages['node_modules/' + name];
    if (version !== versions[name] || !integrity) throw new Error('Unexpected application dependency ' + name);
    return [name, integrity];
  }));

  function source(name) {
    if (!compiled.has(name)) {
      const path = join(dir, 'src', name);
      const ext = existsSync(path + '.tsx') ? '.tsx' : '.ts';
      const text = readFileSync(path + ext, 'utf8');
      hashes[name + ext] = digest(text);
      const result = ts.transpileModule(text, { fileName: name + ext, compilerOptions: {
        module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React
      } });
      compiled.set(name, new Function('exports', 'require', 'console', result.outputText));
    }
    return compiled.get(name);
  }

  function mount(walletClient, host) {
    const events = [];
    const nil = () => null;
    const modules = new Map(Object.entries({
      react: React, '@mui/material': dependency('@mui/material'), '@bsv/sdk': dependency('@bsv/sdk'),
      '@bsv/message-box-client': dependency('@bsv/message-box-client'),
      '@bsv/identity-react': { IdentityCard: ({ identityKey }) => identityKey },
      'react-toastify': { toast: { success: () => events.push('accepted'), error: () => events.push('failed'), info: nil } },
      'components/PaymentForm': nil, 'components/RecentlySentList': nil, 'App.scss': {},
      'utils/constants': { messageboxURL: host },
      'utils/sfx': { playSfx: nil }, 'utils/telemetry': {
        amountBand: nil, reportTelemetryEvent: type => events.push(type), reportTelemetryError: type => events.push(type)
      }
    }));
    function load(name) {
      if (modules.has(name)) return modules.get(name);
      if (name.startsWith('..') || name.startsWith('/')) throw new Error('Invalid source path');
      const exports = {};
      modules.set(name, exports);
      source(name)(exports, id => load(id.startsWith('.') ? posix.join(posix.dirname(name), id) : id), { error: nil });
      return exports;
    }
    const Client = existsSync(join(dir, 'src/utils/CompatiblePeerPayClient.ts'))
      ? load('utils/CompatiblePeerPayClient').CompatiblePeerPayClient : PeerPayClient;
    const client = new Client({ messageBoxHost: host, walletClient, currentNetwork: async () => 'test' });
    client.queryAdvertisements = async () => [];
    modules.set('utils/peerPayClient', { peerPayClient: client });
    const root = createRoot(document.querySelector('main'));
    root.render(React.createElement(load('App').default));
    return { events, client, unmount: () => root.unmount() };
  }
  return { versions, hashes, integrity, mount, close: () => window.close() };
}
