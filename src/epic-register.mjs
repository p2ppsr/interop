import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto';
import { digest, parseJson } from './json.mjs';

export const ISI = 'ISI-7@0.1.0';
export const MAX_ENVELOPE = 4_000_000;
const REGISTER_SCHEMA = 'tpnil-epic-register@1';
const TRUST_SCHEMA = 'tpnil-epic-trust@1';
const PUBLIC_KEY_HEADER = Buffer.from('302a300506032b6570032100', 'hex');
const ROLES = new Set(['issuer', 'payer', 'receiver', 'facilitator', 'subject', 'contributor', 'bidder', 'taker', 'verifier', 'overlay']);
const MODES = new Set(['direct', 'facilitated', 'public', 'sealed', 'onchain', 'basic', 'once', 'disclosure']);
const STATUSES = new Set(['active', 'suspended', 'withdrawn']);
export const PROFILES = new Set([
  'bsv-pay', 'bsv-invoice', '1color-invoice', 'intrinsic-tip', 'expiring-pay', 'legacy-address', 'swap-offer',
  'auction', 'crowdfund', 'fixed-key-invoice'
].map(name => 'https://brc.dev/epic/v1/' + name));
const productPattern = /^[A-Za-z0-9][A-Za-z0-9 ._/@:+-]{0,127}$/u;
const digestPattern = /^[0-9a-f]{64}$/u;

export function ensure(condition, message) {
  if (!condition) throw new Error(message);
}

export function exact(value, keys) {
  ensure(value && typeof value === 'object' && !Array.isArray(value) &&
    Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key)),
  'Missing or unexpected EPIC document fields');
  return value;
}

export const isDigest = value => typeof value === 'string' && value.length === 64 && digestPattern.test(value);
export const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u.exec(value)?.[0] === value;
export const isInteger = value => Number.isSafeInteger(value) && value >= 0;
export const scopeKey = ({ product, artifactDigest, role, profile, mode }) =>
  JSON.stringify([product, artifactDigest, role, profile, mode]);
export const decisionScope = ({ product, artifactDigest, role, profile, modes }) => (
  { product, artifactDigest, role, profile, mode: modes[0] }
);

export function validateScope(scope) {
  const { product, artifactDigest, role, profile, mode } = exact(scope, ['product', 'artifactDigest', 'role', 'profile', 'mode']);
  ensure(typeof product === 'string' && productPattern.exec(product)?.[0] === product &&
    isDigest(artifactDigest) && ROLES.has(role) && PROFILES.has(profile) && MODES.has(mode),
  'Invalid EPIC certification scope');
}

export function base64url(value, byteLength) {
  ensure(typeof value === 'string' && /^[A-Za-z0-9_-]+$/u.exec(value)?.[0] === value, 'Invalid EPIC base64url');
  const bytes = Buffer.from(value, 'base64url');
  ensure(bytes.toString('base64url') === value && (byteLength === undefined || bytes.length === byteLength),
    'Invalid EPIC base64url length or encoding');
  return bytes;
}

export function publicKey(raw) {
  return createPublicKey({
    key: Buffer.concat([PUBLIC_KEY_HEADER, base64url(raw, 32)]),
    format: 'der',
    type: 'spki'
  });
}

export function trustFromPublicKey(keyFileBytes, minimumEpoch) {
  const key = createPublicKey(keyFileBytes);
  ensure(key.asymmetricKeyType === 'ed25519' && isInteger(minimumEpoch), 'Invalid EPIC trust anchor');
  const publicKey = key.export({ format: 'der', type: 'spki' }).subarray(PUBLIC_KEY_HEADER.length).toString('base64url');
  return { schema: TRUST_SCHEMA, publicKey, minimumEpoch };
}

function canonicalDecision(decision, snapshot) {
  const { product, artifactDigest, role, profile, modes, isi, epoch, status, notBefore, notAfter, nextUpdate, evidenceDigest } =
    exact(decision, ['product', 'artifactDigest', 'role', 'profile', 'modes', 'isi', 'epoch', 'status',
      'notBefore', 'notAfter', 'nextUpdate', 'evidenceDigest']);
  ensure(Array.isArray(modes) && modes.length === 1, 'Expected exactly one EPIC decision mode');
  validateScope(decisionScope(decision));
  ensure(isi === ISI && STATUSES.has(status) && isDigest(evidenceDigest) &&
    [epoch, notBefore, notAfter, nextUpdate].every(isInteger) && epoch <= snapshot.epoch &&
    notBefore < notAfter && notBefore < nextUpdate && nextUpdate <= snapshot.nextUpdate,
  'Invalid EPIC decision status, evidence, epoch or time');
  return { product, artifactDigest, role, profile, modes, isi, epoch, status, notBefore, notAfter, nextUpdate, evidenceDigest };
}

function jsonBytes(value) {
  return Buffer.from(JSON.stringify(value), 'utf8');
}

export function encodeEpicSnapshot(snapshot) {
  const { schema, epoch, notBefore, nextUpdate, decisions } =
    exact(snapshot, ['schema', 'epoch', 'notBefore', 'nextUpdate', 'decisions']);
  ensure(schema === REGISTER_SCHEMA && [epoch, notBefore, nextUpdate].every(isInteger) &&
    nextUpdate > notBefore && nextUpdate - notBefore <= 86_400 &&
    Array.isArray(decisions) && decisions.length <= 4096, 'Invalid EPIC register epoch, time or decision inventory');
  let previousKey = '';
  const sorted = decisions.map(decision => {
    const canonical = canonicalDecision(decision, snapshot);
    const key = scopeKey(decisionScope(canonical));
    ensure(previousKey < key, 'EPIC decisions must be distinct and ordered by scope key');
    previousKey = key;
    return canonical;
  });
  return jsonBytes({ schema, epoch, notBefore, nextUpdate, decisions: sorted });
}

function encodeEnvelope(payload, signature) {
  const envelope = jsonBytes({ payload: payload.toString('base64url'), signature: signature.toString('base64url') });
  ensure(envelope.length <= MAX_ENVELOPE, 'EPIC envelope size exceeded');
  return envelope;
}

export function checkEpicAnchor(anchor) {
  const { schema, publicKey: key, minimumEpoch } = exact(anchor, ['schema', 'publicKey', 'minimumEpoch']);
  ensure(schema === TRUST_SCHEMA && isInteger(minimumEpoch), 'Invalid EPIC trust anchor');
  return publicKey(key);
}

export function readEpicEnvelope(bytes, anchor) {
  ensure(Buffer.isBuffer(bytes) && bytes.length <= MAX_ENVELOPE, 'EPIC envelope size exceeded');
  const { payload, signature } = exact(parseJson(bytes), ['payload', 'signature']);
  const body = base64url(payload);
  const sig = base64url(signature, 64);
  ensure(bytes.equals(encodeEnvelope(body, sig)), 'Noncanonical EPIC register envelope');
  ensure(verify(null, body, checkEpicAnchor(anchor), sig), 'Untrusted EPIC register signature');
  const snapshot = parseJson(body);
  ensure(body.equals(encodeEpicSnapshot(snapshot)), 'Noncanonical EPIC register snapshot');
  ensure(snapshot.epoch >= anchor.minimumEpoch, 'EPIC register below trust anchor epoch');
  return { snapshot, checkpoint: { epoch: snapshot.epoch, digest: digest(body) } };
}

export function assessEpicEnvelope(bytes, anchor, checkpoint, now = Math.floor(Date.now() / 1000)) {
  const current = readEpicEnvelope(bytes, anchor);
  if (checkpoint !== null) {
    exact(checkpoint, ['epoch', 'digest']);
    ensure(isInteger(checkpoint.epoch) && isDigest(checkpoint.digest), 'Invalid EPIC checkpoint');
    ensure(current.checkpoint.epoch > checkpoint.epoch ||
      (current.checkpoint.epoch === checkpoint.epoch && current.checkpoint.digest === checkpoint.digest),
    'EPIC register rollback or same-epoch equivocation');
  }
  const { snapshot } = current;
  ensure(isInteger(now) && snapshot.notBefore <= now && now < snapshot.nextUpdate, 'EPIC register is future or stale');
  return {
    checkpoint: current.checkpoint,
    decisions: snapshot.decisions,
    authorized: snapshot.decisions.filter(d => (
      d.status === 'active' && d.notBefore <= now && now < Math.min(d.notAfter, d.nextUpdate)
    )).map(decisionScope)
  };
}

export function makeEpicEnvelope(snapshot, keyBytes, anchor) {
  const body = encodeEpicSnapshot(snapshot);
  const key = createPrivateKey(keyBytes);
  ensure(key.asymmetricKeyType === 'ed25519', 'Invalid EPIC register signing key');
  const bytes = encodeEnvelope(body, sign(null, body, key));
  readEpicEnvelope(bytes, anchor);
  return bytes;
}
