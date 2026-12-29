// SPDX-License-Identifier: Apache-2.0
// LAB_SELF_TEST_ONLY. Load reviewed source only. Never provide a signer or relay.
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join, posix, resolve } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { JSDOM } from 'jsdom';
import ts from 'typescript';
import { digest, hashJson } from '../../../src/json.mjs';
import { cases, hosted, seal, source, verify } from './costs-verify.mjs';

const [dir, output] = process.argv.slice(2);
assert.ok(dir && output, 'Usage: node costs-run.mjs FRONTEND OUTPUT.json');
const paths = ['package-lock.json', 'src/App.tsx',
  ...['PaymentList', 'PaymentCost', 'PaymentForm', 'SatoshiAmount', 'SatoshiInput'].map(n => 'src/components/' + n + '.tsx'),
  ...['CompatiblePeerPayClient', 'paymentTransaction', 'paymentCosts', 'paymentCompatibility',
    'paymentReview', 'hostedSender', 'walletCompatibility', 'byteArrayCompatibility', 'peerPayClient']
    .map(n => 'src/utils/' + n + '.ts')];
const files = paths.map(path => [path, readFileSync(join(dir, path))]);
assert.equal(hashJson(Object.fromEntries(files.map(([p, data]) => [p, digest(data)]))), source);
const { packages } = JSON.parse(files[0][1]);
const dependency = createRequire(resolve(dir, 'package.json'));
const compiled = new Map();
for (const [path, bytes] of files.slice(1)) {
  const result = ts.transpileModule(bytes.toString(), { fileName: path, compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true, jsx: ts.JsxEmit.React
  } });
  compiled.set(path.slice(4).replace(/\.tsx?$/, ''), new Function('exports', 'require', result.outputText));
}

let network = 0;
function forbidden() { network++; throw Error('No transport available'); }
globalThis.fetch = forbidden;
const dom = new JSDOM('<main></main>', { url: hosted, pretendToBeVisual: true });
const { window } = dom;
for (const name of ['window', 'document', 'localStorage', 'sessionStorage', 'HTMLElement', 'Element',
  'Node', 'HTMLInputElement', 'DocumentFragment', 'getComputedStyle']) {
  Object.defineProperty(globalThis, name, { configurable: true, value: window[name] });
}

function installed(name) {
  const manifest = JSON.parse(readFileSync(join(dir, 'node_modules', name, 'package.json')));
  const locked = packages['node_modules/' + name];
  assert.equal(manifest.version, locked.version);
  assert.ok(locked.integrity);
  return dependency(name);
}
const React = installed('react');
const { flushSync } = installed('react-dom');
const { createRoot } = dependency('react-dom/client');
const sdk = installed('@bsv/sdk');
const messages = installed('@bsv/message-box-client');
const go = installed('@babbage/go');
const mui = installed('@mui/material');
const icons = installed('@mui/icons-material');
const recipient = '0279be667ef9dcbbac55a06295ce870b07029bfcdb2dce28d959f2815b16f81798';
// Distinct fixture keys make it possible to identify a reversed destination,
// even if the proposed total is right.
const platform = '0247632654abc935c66c68eb6797f7f1b300dfe3107cacad7c86b69176d938bbfb';
const scripts = new Map([recipient, platform].map((key, i) => [
  new sdk.P2PKH().lock(sdk.PublicKey.fromString(key).toAddress()).toHex(), i ? 'platform' : 'recipient'
]));
const relay = 'https://fixture.invalid';
const nil = () => null;
const button = label => [...document.querySelectorAll('button')].find(b => b.textContent === label);
const sats = (text, pattern) => {
  const value = pattern.exec(text)?.[1];
  return value ? Number(value.replaceAll(',', '')) : null;
};
async function until(ready) {
  for (let i = 0; i < 100; i++) {
    if (ready()) return;
    await wait(10);
  }
  throw Error('Timed out waiting for the application');
}

async function exercise([origin, action, amount], repetition) {
  dom.reconfigure({ url: origin });
  Object.assign(globalThis, { location: window.location, origin });
  localStorage.clear();
  sessionStorage.clear();
  const events = [], proposals = [];
  const send = action === 'send' || action === 'lost-send';
  const lost = action === 'lost-send' || action === 'lost-return';
  const tx = new sdk.Transaction();
  tx.addOutput({ satoshis: amount, lockingScript: sdk.LockingScript.fromHex('51') });
  const payment = { messageId: 'original', sender: recipient, token: {
    amount, transaction: tx.toAtomicBEEF(), customInstructions: { derivationPrefix: 'AQ==', derivationSuffix: 'Ag==' }
  } };
  class Wallet {
    async getNetwork() { return { network: 'mainnet' }; }
    async createHmac() { return { hmac: Array(32).fill(4) }; }
    async getPublicKey({ counterparty }) {
      assert.ok([recipient, platform].includes(counterparty));
      return { publicKey: counterparty };
    }
    async createAction(args) {
      events.push('proposal');
      const outputs = args.outputs.map(o => [scripts.get(o.lockingScript) ?? 'unknown', o.satoshis]);
      proposals.push({ outputs, signAndProcess: args.options?.signAndProcess });
      if (lost) throw Error('Reply interrupted');
      throw Object.assign(Error('Declined'), { code: 'WERR_UNAUTHORIZED' });
    }
  }
  class Client extends messages.PeerPayClient {
    async resolveHostForRecipient(key) { assert.equal(key, recipient); return relay; }
    async acceptPayment(notice) {
      assert.equal(notice, payment);
      events.push('credit');
      return { paymentResult: { accepted: true } };
    }
    sendMessage() { forbidden(); }
    sendLiveMessage() { forbidden(); }
  }
  const rootNode = document.querySelector('main');
  let root;
  const toast = { error: message => { toast.errorText = message; }, success: nil, info: nil };
  function mount() {
    const modules = new Map(Object.entries({
      react: React, '@mui/material': mui, '@mui/icons-material': icons, '@babbage/go': go,
      '@bsv/sdk': { ...sdk, WalletClient: Wallet }, '@bsv/message-box-client': { ...messages, PeerPayClient: Client },
      '@bsv/identity-react': { IdentityCard: nil, IdentitySearchField: ({ onIdentitySelected }) =>
        React.createElement('button', { type: 'button', onClick: () => onIdentitySelected({ identityKey: recipient, name: 'Fixture' }) }, 'Choose') },
      'components/ContactModal': nil, 'components/RecentlySentList': nil, 'App.scss': {}, 'react-toastify': { toast },
      'utils/sfx': { playSfx: nil }, 'utils/telemetry': { amountBand: nil, reportTelemetryError: nil, reportTelemetryEvent: nil },
      'utils/constants': { messageboxURL: relay },
      'utils/useInbox': { useInbox: () => ({
        payments: send ? [] : [payment], inboxStatus: 'ready', refresh: nil,
        finish: notice => { assert.equal(notice, payment); events.push('finish'); }
      }) }
    }));
    function load(name) {
      if (modules.has(name)) return modules.get(name);
      const run = compiled.get(name);
      assert.ok(run, name);
      const exports = {};
      modules.set(name, exports);
      run(exports, id => load(id.startsWith('.') ? posix.join(posix.dirname(name), id) : id));
      return exports;
    }
    root = createRoot(rootNode);
    flushSync(() => root.render(React.createElement(load('App').default)));
  }
  let review = null, reopened = null, outcome;
  try {
    mount();
    const warning = () => rootNode.textContent.includes(send
      ? 'Check wallet history and ask the recipient before sending again.'
      : 'The return is unconfirmed. Check wallet history');
    if (send) {
      flushSync(() => button('Choose').click());
      const input = document.querySelector('input');
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, String(amount));
      flushSync(() => input.dispatchEvent(new window.Event('input', { bubbles: true })));
      const text = document.querySelector('#payment-cost').textContent;
      const fee = sats(text, /Metanet platform fee · ([\d,]+) sats/) ?? 0;
      // A total with a surcharge needs a visible breakdown. On an uncharged
      // origin the amount field and the total are the entire disclosure.
      const disclosed = sats(text, /For recipient · ([\d,]+) sats/);
      review = { recipient: disclosed ?? (fee ? null : Number(input.value)),
        total: sats(text, /Total ([\d,]+) sats before wallet fees/), fee };
      button('Send Payment').click();
      await until(() => warning() || rootNode.textContent.includes('Payment not approved'));
      outcome = warning() ? 'unconfirmed' : 'refused';
    } else if (button('Return').disabled) {
      button('Return').click();
      outcome = 'disabled';
    } else {
      flushSync(() => button('Return').click());
      const dialog = document.querySelector('[role=dialog]');
      const text = dialog.textContent;
      review = { incoming: sats(text, /receive ([\d,]+) sats/), returned: sats(text, /return ([\d,]+) sats/),
        kept: sats(text, /keep ([\d,]+) sats before wallet fees/), fee: text.includes('No platform fee') ? 0 : null };
      dialog.querySelector('button:last-child').click();
      await until(() => warning() || toast.errorText);
      outcome = warning() ? 'unconfirmed' : toast.errorText.includes('Return not sent') ? 'refused' : 'unknown';
    }
    if (lost) {
      root.unmount();
      sessionStorage.clear();
      mount();
      const control = button(send ? 'Send Payment' : 'Return');
      reopened = { warning: warning(), disabled: send ? !control : control.disabled };
      control?.click();
      await wait(10);
    }
  } finally {
    root?.unmount();
  }
  return { origin, action, amount, repetition, review, events, proposals, outcome, reopened };
}

try {
  const rows = [];
  for (const repetition of [1, 2]) {
    for (const scenario of cases) rows.push(await exercise(scenario, repetition));
  }
  const report = seal(rows, network);
  writeFileSync(output, JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  console.log(verify(report));
} finally {
  window.close();
}
