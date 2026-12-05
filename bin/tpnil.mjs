#!/usr/bin/env node
import fs from 'node:fs';
import { createHash } from 'node:crypto';
import { checkRepository } from '../src/core.mjs';
import { reviewIntakeFile } from '../src/intake.mjs';
import { runDemo } from '../src/demo.mjs';
import { verifyJournal, verifyPrefix } from '../src/journal.mjs';
import { runQualification, verifyQualification } from '../src/qualification.mjs';
import { archiveNativeQualification, verifyNativeQualification } from '../src/native-qualification.mjs';
import { qualifyStandardFixtures } from '../src/standards.mjs';
import { runComponentQualification, verifyComponentQualification } from '../src/component-qualification.mjs';
import { archiveRuntimeQualification, verifyRuntimeQualification } from '../src/runtime-qualification.mjs';
import { archiveReferenceQualification, verifyReferenceQualification } from '../src/reference-qualification.mjs';
import { archiveSynthesisStackQualification, verifySynthesisStackQualification } from '../src/synthesis-stack-qualification.mjs';
import { paymentMatrix } from '../src/payment-journeys.mjs';
import { evaluateWalletProfileFiles } from '../src/wallet-profiles.mjs';
import { requiredEpicCases } from '../src/epic-cases.mjs';
import { assessEpicEvidence, assessmentDigest, createEpicReview, loadDocument } from '../src/epic-evidence.mjs';
import { issueEpicRegister } from '../src/epic-publication.mjs';
import { assessEpicEnvelope, MAX_ENVELOPE, trustFromPublicKey, validateScope } from '../src/epic-register.mjs';

try {
  const [command, ...args] = process.argv.slice(2);
  let result;
  if (command === 'check' && args.length === 0) result = checkRepository();
  else if (command === 'payment-matrix' && (args.length === 0 || (args.length === 1 && args[0] === '--summary'))) {
    const matrix = paymentMatrix();
    result = args.length ? { ...matrix, cells: undefined } : matrix;
  }
  else if (command === 'evaluate-wallet-profiles' && args.length === 3) result = evaluateWalletProfileFiles(...args);
  else if (command === 'epic-cases' && args.length === 1) {
    const scope = loadDocument(args[0]);
    validateScope(scope);
    result = requiredEpicCases(scope);
  } else if (command === 'epic-assess' && args.length === 1) {
    const assessment = assessEpicEvidence(args[0]);
    result = { digest: assessmentDigest(assessment), assessment };
  } else if (command === 'epic-review' && args.length === 3) {
    result = createEpicReview(args[0], args[1], fs.readFileSync(args[2]));
  } else if (command === 'epic-trust' && args.length === 2 && /^(0|[1-9][0-9]*)$/u.test(args[1])) {
    result = trustFromPublicKey(fs.readFileSync(args[0]), Number(args[1]));
  } else if (command === 'epic-verify' && args.length === 3) {
    const [envelope, anchor, checkpoint] = args;
    const stat = fs.lstatSync(envelope);
    if (!stat.isFile() || stat.size > MAX_ENVELOPE) throw new Error('Invalid EPIC envelope file');
    result = assessEpicEnvelope(fs.readFileSync(envelope), loadDocument(anchor),
      checkpoint === '-' ? null : loadDocument(checkpoint));
  } else if (command === 'epic-issue' && args.length === 8) {
    const [state, policy, anchor, previousAnchor, checkpoint, key, candidate, evidenceRoot] = args;
    result = issueEpicRegister(state, loadDocument(policy), loadDocument(anchor),
      previousAnchor === '-' ? null : loadDocument(previousAnchor), checkpoint === '-' ? null : loadDocument(checkpoint),
      fs.readFileSync(key), loadDocument(candidate), evidenceRoot);
  }
  else if (command === 'qualify-standards' && args.length === 0) result = qualifyStandardFixtures();
  else if (command === 'review-intake' && args.length === 2) {
    result = await reviewIntakeFile(args[0], args[1]);
    if (result.readiness === 'BLOCKED') process.exitCode = 1;
  }
  else if (command === 'demo' && args.length <= 1) result = runDemo(args[0] ?? 'out/demo');
  else if (command === 'run-qualification' && args.length === 4) {
    result = await runQualification(args[0], args[1], args[2], args[3]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'verify-qualification' && args.length === 1) {
    result = verifyQualification(args[0]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'archive-native-qualification' && args.length === 3) {
    result = archiveNativeQualification(args[0], args[1], args[2]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'verify-native-qualification' && args.length === 1) {
    result = verifyNativeQualification(args[0]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'run-component-qualification' && args.length === 4) {
    result = runComponentQualification(args[0], args[1], args[2], args[3]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'verify-component-qualification' && args.length === 1) {
    result = verifyComponentQualification(args[0]);
    if (result.overall !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'archive-runtime-qualification' && args.length === 4) {
    result = archiveRuntimeQualification(args[0], args[1], args[2], args[3]);
  }
  else if (command === 'verify-runtime-qualification' && args.length === 1) {
    result = verifyRuntimeQualification(args[0]);
    if (result.outcome !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'archive-reference-qualification' && args.length === 2) {
    result = archiveReferenceQualification(args[0], args[1]);
  }
  else if (command === 'verify-reference-qualification' && args.length === 1) {
    result = verifyReferenceQualification(args[0]);
    if (result.outcome !== 'PASS') process.exitCode = 1;
  }
  else if (command === 'archive-synthesis-stack' && args.length === 2) {
    result = archiveSynthesisStackQualification(args[0], args[1]);
  }
  else if (command === 'verify-synthesis-stack' && args.length === 1) {
    result = verifySynthesisStackQualification(args[0]);
    if (result.outcome !== 'PASS') process.exitCode = 1;
  }
  else if (['verify', 'replay'].includes(command) && args.length === 1) {
    const state = verifyJournal(args[0]);
    result = { verifiedRuns: state.entries.length, replayed: true, head: state.head, claim: 'LAB_SELF_TEST_ONLY', outcomes: state.results.map(x => x.overall) };
    if (state.results.some(r => r.overall !== 'PASS')) process.exitCode = 1;
  } else if (command === 'verify-prefix' && args.length === 2) result = verifyPrefix(args[0], args[1]);
  else if (command === 'verify-artifact' && args.length === 2 && /^[a-f0-9]{64}$/.test(args[1])) {
    const hash = createHash('sha256'); let size = 0;
    if (!fs.lstatSync(args[0]).isFile()) throw new Error('Expected regular artifact file');
    for await (const chunk of fs.createReadStream(args[0])) { hash.update(chunk); size += chunk.length; }
    const actual = hash.digest('hex');
    if (actual !== args[1]) throw new Error('Artifact digest mismatch');
    result = { sha256: actual, size, verified: true };
  } else throw new Error('Usage: tpnil check | evaluate-wallet-profiles <plan> <record> <evidence-root> | payment-matrix [--summary] | qualify-standards | demo [new-directory] | verify <journal> | replay <journal> | verify-prefix <old> <new> | verify-artifact <file> <sha256> | review-intake <record> <artifact> | run-qualification <plan> <artifact-root> <output> <runner-id> | verify-qualification <output> | archive-native-qualification <plan> <evidence> <output> | verify-native-qualification <output> | run-component-qualification <plan> <source-root> <output> <runner-id> | verify-component-qualification <output> | archive-runtime-qualification <profile> <runtime-manifest> <result> <output> | verify-runtime-qualification <output> | archive-reference-qualification <result> <output> | verify-reference-qualification <output> | archive-synthesis-stack <source> <output> | verify-synthesis-stack <output> | epic-cases <scope> | epic-assess <evidence> | epic-review <evidence> <reviewer-id> <review-key> | epic-trust <public-key> <minimum-epoch> | epic-verify <envelope> <anchor> <checkpoint|-> | epic-issue <state> <policy> <anchor> <previous-anchor|-> <checkpoint|-> <key> <candidate> <evidence-root>');
  process.stdout.write(JSON.stringify(result, null, 2) + '\n');
} catch (error) {
  process.stderr.write(`TPNIL ERROR: ${error.message}\n`);
  process.exitCode = 2;
}
