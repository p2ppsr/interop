import fs from 'node:fs';
import path from 'node:path';
import { createPrivateKey, sign, verify } from 'node:crypto';
import { artifactBytes } from './core.mjs';
import { canonical, equal, hashJson, parseJson } from './json.mjs';
import { requiredEpicCases } from './epic-cases.mjs';
import {
  ISI, base64url, decisionScope, ensure, exact, isDigest, isId, isInteger, publicKey, validateScope
} from './epic-register.mjs';

const PLAN_SCHEMA = 'tpnil-epic-plan@1';
const TRANSCRIPT_SCHEMA = 'tpnil-epic-transcript@1';
const REPORT_SCHEMA = 'tpnil-epic-assessment@1';
const REVIEW_SCHEMA = 'tpnil-epic-review@1';
const POLICY_SCHEMA = 'tpnil-epic-publication-policy@1';
const STANDARD_SHA = /^[0-9a-f]{40}$/u;
const claims = new Set(['LAB_SELF_TEST_ONLY', 'SUT_EVALUATION']);
const platforms = new Set(['backend', 'desktop', 'browser', 'ios', 'android']);
const devices = new Set(['native-os', 'physical-device', 'virtual-device', 'isolated-service', 'browser-engine']);

export function loadDocument(file, maxBytes = 4_000_000) {
  const stat = fs.lstatSync(file);
  ensure(stat.isFile() && stat.size <= maxBytes, 'Invalid EPIC control document type or size');
  return parseJson(fs.readFileSync(file));
}

function implementation(entry) {
  const { artifactDigest, sourceFamily, organization, platform, device, runtimeDigest, collectorDigest } = exact(entry, [
    'artifactDigest', 'sourceFamily', 'organization', 'platform', 'device', 'runtimeDigest', 'collectorDigest'
  ]);
  ensure([artifactDigest, runtimeDigest, collectorDigest].every(isDigest) &&
    [sourceFamily, organization].every(isId) && platforms.has(platform) && devices.has(device),
  'Incomplete EPIC implementation identity');
  if (platform === 'ios' || platform === 'android') {
    ensure(['physical-device', 'virtual-device'].includes(device), 'Mobile qualification requires a native OS runtime');
  }
}

function reviewPlan(plan) {
  const { schema, isi, claim, brcRevision, scope, environment, oracle, frozenAt, components, implementations } =
    exact(plan, ['schema', 'isi', 'claim', 'brcRevision', 'scope', 'environment', 'oracle', 'frozenAt', 'components', 'implementations']);
  ensure(schema === PLAN_SCHEMA && isi === ISI && claims.has(claim) &&
    typeof brcRevision === 'string' && brcRevision.length === 40 && STANDARD_SHA.test(brcRevision) &&
    isInteger(frozenAt), 'Invalid EPIC assessment plan');
  validateScope(scope);
  const { network, scheme, publicBroadcast, digest: runtimeDigest } =
    exact(environment, ['network', 'scheme', 'publicBroadcast', 'digest']);
  ensure(['isolated-regtest', 'isolated-configured-mainnet'].includes(network) &&
    scheme === 'epic-unsafe' && publicBroadcast === false && isDigest(runtimeDigest), 'EPIC lab isolation required');
  for (const deployment of Object.values(exact(components, ['subject', 'counterpart']))) {
    exact(deployment, ['wallet', 'receiver', 'processor', 'chainTracker', 'overlay', 'journal']);
    ensure(Object.values(deployment).every(isDigest), 'Pin exact deployed EPIC components and journal');
  }
  exact(oracle, ['organization', 'artifactDigest']);
  ensure(isId(oracle.organization) && isDigest(oracle.artifactDigest), 'Pin an independent EPIC oracle');
  ensure(Array.isArray(implementations) && implementations.length === 2, 'Two implementations are required');
  implementations.forEach(implementation);
  const [subject, counterpart] = implementations;
  ensure(subject.artifactDigest === scope.artifactDigest, 'Subject artifact does not match decision scope');
  ensure(subject.artifactDigest !== counterpart.artifactDigest && subject.sourceFamily !== counterpart.sourceFamily &&
    subject.organization !== counterpart.organization && subject.collectorDigest !== counterpart.collectorDigest &&
    implementations.every(value => value.organization !== oracle.organization),
  'Implementations and independent evidence sources must be distinct');
}

function checkEvidence(directory, reference) {
  const { path: location, sha256, size } = exact(reference, ['path', 'sha256', 'size']);
  ensure(typeof location === 'string' && isDigest(sha256) && isInteger(size) && size > 0, 'Invalid EPIC evidence reference');
  artifactBytes(directory, reference);
}

function readTranscript(directory, index, plan, required) {
  const name = index === 0 ? 'subject' : 'counterpart';
  const evidenceDir = path.join(directory, name);
  ensure(fs.lstatSync(evidenceDir).isDirectory(), 'Expected an EPIC transcript directory');
  const transcript = loadDocument(path.join(evidenceDir, 'transcript.json'));
  const { schema, planDigest, implementation: actual, startedAt, finishedAt, cases } =
    exact(transcript, ['schema', 'planDigest', 'implementation', 'startedAt', 'finishedAt', 'cases']);
  ensure(schema === TRANSCRIPT_SCHEMA && planDigest === hashJson(plan) &&
    equal(actual, plan.implementations[index]) && [startedAt, finishedAt].every(isInteger) &&
    plan.frozenAt <= startedAt && startedAt < finishedAt, 'Transcript is not bound to the EPIC run');
  exact(cases, Object.keys(required));
  for (const [id, assertions] of Object.entries(required)) {
    const entry = exact(cases[id], ['observed', 'input', 'wire', 'state', 'oracle', 'comparable']);
    exact(entry.observed, assertions);
    ensure(Object.values(entry.observed).every(value => value === true || value === false || value === null),
      'Expected true, false or null per observed predicate');
    for (const part of ['input', 'wire', 'state', 'oracle']) checkEvidence(evidenceDir, entry[part]);
    ensure(new Set(['input', 'wire', 'state', 'oracle'].map(part => entry[part].path)).size === 4,
      'Retain distinct input, wire, state and oracle artifacts');
    if (id === 'encoding' || id === 'settlement' || id === 'addressedInvoice' || id === 'disclosure') {
      checkEvidence(evidenceDir, entry.comparable);
    } else ensure(entry.comparable === null, 'Unexpected byte-comparison artifact');
  }
  return transcript;
}

export function assessEpicEvidence(directory) {
  ensure(fs.lstatSync(directory).isDirectory(), 'Expected an EPIC assessment directory');
  const plan = loadDocument(path.join(directory, 'plan.json'));
  reviewPlan(plan);
  const required = requiredEpicCases(plan.scope);
  const transcripts = [0, 1].map(index => readTranscript(directory, index, plan, required));
  const [subject, counterpart] = transcripts;
  ensure(hashJson(subject) !== hashJson(counterpart), 'Duplicate EPIC transcripts');
  const outcomes = Object.entries(required).flatMap(([id, assertions]) => {
    const subjectCase = subject.cases[id];
    const counterpartCase = counterpart.cases[id];
    const fixturePass = subjectCase.input.sha256 === counterpartCase.input.sha256;
    const comparisonPass = subjectCase.comparable?.sha256 === counterpartCase.comparable?.sha256;
    return [
      { case: id, predicate: 'identicalInputs', status: fixturePass ? 'PASS' : 'FAIL' },
      ...(subjectCase.comparable ? [{ case: id, predicate: 'identicalFixedBytes', status: comparisonPass ? 'PASS' : 'FAIL' }] : []),
      ...assertions.map(predicate => {
        const observed = [subjectCase.observed[predicate], counterpartCase.observed[predicate]];
        const status = observed.includes(false) ? 'FAIL' : observed.includes(null) ? 'BLOCKED' : 'PASS';
        return { case: id, predicate, status, observed };
      })
    ];
  });
  const overall = outcomes.some(o => o.status === 'FAIL') ? 'FAIL' : outcomes.some(o => o.status === 'BLOCKED') ? 'BLOCKED' : 'PASS';
  return {
    schema: REPORT_SCHEMA,
    isi: ISI,
    claim: plan.claim,
    planDigest: hashJson(plan),
    transcriptDigests: transcripts.map(hashJson),
    scope: plan.scope,
    brcRevision: plan.brcRevision,
    evaluatedAt: Math.max(subject.finishedAt, counterpart.finishedAt),
    organizations: [...plan.implementations.map(i => i.organization), plan.oracle.organization],
    overall,
    outcomes
  };
}

export function createEpicReview(directory, reviewerId, keyBytes) {
  const report = assessEpicEvidence(directory);
  ensure(report.claim === 'SUT_EVALUATION' && report.overall === 'PASS', 'EPIC review requires passing SUT evidence');
  ensure(isId(reviewerId), 'Invalid EPIC reviewer ID');
  const key = createPrivateKey(keyBytes);
  ensure(key.asymmetricKeyType === 'ed25519', 'Invalid EPIC review signing key');
  const body = { schema: REVIEW_SCHEMA, reviewerId, reportDigest: hashJson(report) };
  return { ...body, signature: sign(null, Buffer.from(canonical(body)), key).toString('base64url') };
}

export function checkPublicationPolicy(policy, anchor) {
  const { schema, isi, approvedBrcRevision, reviewers } = exact(policy, ['schema', 'isi', 'approvedBrcRevision', 'reviewers']);
  ensure(schema === POLICY_SCHEMA && isi === ISI && typeof approvedBrcRevision === 'string' &&
    approvedBrcRevision.length === 40 && STANDARD_SHA.test(approvedBrcRevision) &&
    Array.isArray(reviewers) && reviewers.length >= 2, 'Invalid EPIC publication policy');
  for (const reviewer of reviewers) {
    const { id, organization, publicKey } = exact(reviewer, ['id', 'organization', 'publicKey']);
    ensure(isId(id) && isId(organization) && publicKey !== anchor.publicKey, 'Invalid or nonindependent EPIC reviewer');
    base64url(publicKey, 32);
  }
  for (const field of ['id', 'publicKey']) {
    ensure(new Set(reviewers.map(r => r[field])).size === reviewers.length, 'Duplicate EPIC reviewer or review key');
  }
}

export function checkActiveEvidence(directory, decision, policy) {
  const root = path.join(directory, decision.evidenceDigest);
  const report = assessEpicEvidence(root);
  ensure(hashJson(report) === decision.evidenceDigest && report.claim === 'SUT_EVALUATION' &&
    report.overall === 'PASS' && report.brcRevision === policy.approvedBrcRevision &&
    report.evaluatedAt <= decision.notBefore && equal(report.scope, decisionScope(decision)),
  'EPIC active decision lacks exact, approved passing evidence');
  const approvals = loadDocument(path.join(root, 'approvals.json'));
  ensure(Array.isArray(approvals) && approvals.length === 2, 'Two independent EPIC approvals are required');
  const organizations = new Set(report.organizations);
  for (const approval of approvals) {
    const { schema, reviewerId, reportDigest, signature } = exact(approval, ['schema', 'reviewerId', 'reportDigest', 'signature']);
    const reviewer = policy.reviewers.find(candidate => candidate.id === reviewerId);
    ensure(schema === REVIEW_SCHEMA && reportDigest === decision.evidenceDigest && reviewer &&
      !organizations.has(reviewer.organization), 'EPIC approval is missing, mismatched or conflicted');
    const body = Buffer.from(canonical({ schema, reviewerId, reportDigest }));
    ensure(verify(null, body, publicKey(reviewer.publicKey), base64url(signature, 64)), 'Invalid EPIC approval signature');
    organizations.add(reviewer.organization);
  }
}

export const assessmentDigest = hashJson;
