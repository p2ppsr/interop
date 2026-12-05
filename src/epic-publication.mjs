import fs from 'node:fs';
import path from 'node:path';
import { checkActiveEvidence, checkPublicationPolicy } from './epic-evidence.mjs';
import {
  assessEpicEnvelope, checkEpicAnchor, decisionScope, encodeEpicSnapshot, ensure, makeEpicEnvelope,
  readEpicEnvelope, scopeKey
} from './epic-register.mjs';
import { equal } from './json.mjs';

function checkSuccessor(candidate, previous, anchor, previousAnchor) {
  if (!previous) {
    ensure(previousAnchor === null && candidate.epoch === anchor.minimumEpoch && candidate.decisions.length === 0,
      'EPIC genesis must use the root minimum epoch and an empty register');
    return;
  }
  ensure(candidate.epoch === previous.epoch + 1 && candidate.notBefore >= previous.notBefore,
    'EPIC publication must advance the authenticated predecessor');
  if (previousAnchor !== null) {
    ensure(anchor.publicKey !== previousAnchor.publicKey && anchor.minimumEpoch === candidate.epoch,
      'A replacement EPIC root must pin the next epoch');
  }
  const successors = new Map(candidate.decisions.map(d => [scopeKey(decisionScope(d)), d]));
  for (const old of previous.decisions) {
    const next = successors.get(scopeKey(decisionScope(old)));
    ensure(next, 'Carry forward every EPIC scope and its status');
    ensure(old.status !== 'withdrawn' || next.status === 'withdrawn', 'A withdrawn EPIC scope is permanent');
    if (old.status !== next.status || old.evidenceDigest !== next.evidenceDigest ||
        old.notBefore !== next.notBefore || old.notAfter !== next.notAfter) {
      ensure(next.epoch === candidate.epoch, 'A material EPIC decision change requires the new epoch');
    } else ensure(next.epoch === old.epoch, 'Preserve the EPIC decision epoch during refresh');
    if (next.status !== 'active') {
      ensure(next.evidenceDigest === old.evidenceDigest, 'A status change must retain its prior EPIC evidence reference');
    }
    if (old.status === 'suspended' && next.status === 'active') {
      ensure(next.evidenceDigest !== old.evidenceDigest, 'Reinstatement requires newly approved EPIC evidence');
    }
    successors.delete(scopeKey(decisionScope(old)));
  }
  for (const next of successors.values()) {
    ensure(next.status === 'active' && next.epoch === candidate.epoch, 'New EPIC scopes need a current active decision');
  }
}

function writeDurableEnvelope(state, file, bytes) {
  const tempDir = fs.mkdtempSync(path.join(state, '.envelope-'));
  try {
    const scratch = path.join(tempDir, 'register.json');
    const fd = fs.openSync(scratch, 'wx', 0o644);
    try {
      fs.writeFileSync(fd, bytes);
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.linkSync(scratch, file);
    const stateFd = fs.openSync(state, 'r');
    try {
      fs.fsyncSync(stateFd);
    } finally {
      fs.closeSync(stateFd);
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true });
  }
}

export function issueEpicRegister(state, policy, anchor, previousAnchor, previousCheckpoint, keyBytes, candidate, evidenceRoot,
  now = Math.floor(Date.now() / 1000)) {
  checkEpicAnchor(anchor);
  if (previousAnchor !== null) checkEpicAnchor(previousAnchor);
  checkPublicationPolicy(policy, anchor);
  encodeEpicSnapshot(candidate);
  ensure(candidate.notBefore <= now && now < candidate.nextUpdate, 'Publish a current EPIC register window');
  const lock = path.join(state, '.publication.lock');
  fs.mkdirSync(lock, { mode: 0o700 });
  try {
    fs.writeFileSync(path.join(lock, 'owner'), String(process.pid) + '\n', { flag: 'wx', mode: 0o600 });
    const history = fs.readdirSync(state).filter(name => /^[0-9]{16}\.json$/u.test(name)).sort();
    let previous = null;
    if (history.length) {
      const head = path.join(state, history.at(-1));
      ensure(fs.lstatSync(head).isFile(), 'Expected a regular EPIC register history file');
      const current = readEpicEnvelope(fs.readFileSync(head), previousAnchor ?? anchor);
      ensure(equal(current.checkpoint, previousCheckpoint), 'EPIC issuer archive does not match the independent checkpoint');
      previous = current.snapshot;
      ensure(history.at(-1) === String(previous.epoch).padStart(16, '0') + '.json',
        'EPIC history filename must match authenticated epoch');
    } else ensure(previousCheckpoint === null, 'EPIC issuer archive missing for the independent checkpoint');
    checkSuccessor(candidate, previous, anchor, previousAnchor);
    for (const decision of candidate.decisions.filter(entry => entry.status === 'active')) {
      checkActiveEvidence(evidenceRoot, decision, policy);
    }
    const bytes = makeEpicEnvelope(candidate, keyBytes, anchor);
    const { checkpoint } = assessEpicEnvelope(bytes, anchor, null, now);
    const file = path.join(state, String(candidate.epoch).padStart(16, '0') + '.json');
    writeDurableEnvelope(state, file, bytes);
    return { file, checkpoint, decisions: candidate.decisions.length };
  } finally {
    fs.rmSync(lock, { recursive: true });
  }
}
