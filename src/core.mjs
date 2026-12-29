import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { canonical, digest, hashJson, parseJson, validate, equal } from './json.mjs';

export const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
export const VERSION = '0.1.0'; // Stable self-test and evidence protocol.
export const RELEASE_VERSION = '0.6.0';
export const readJson = file => parseJson(fs.readFileSync(file));
const schemas = new Map();
export function checkSchema(name, value) {
  if (!schemas.has(name)) schemas.set(name, readJson(path.join(ROOT, 'schemas', `${name}.schema.json`)));
  validate(schemas.get(name), value);
}
export function unique(values, label) {
  if (new Set(values).size !== values.length) throw new Error(`Duplicate ${label}`);
}
export function checkPlan(plan) {
  checkSchema('self-test-plan', plan);
  unique(plan.assertions.map(a => a.id), 'assertion ID');
  unique(plan.artifacts.map(a => a.id), 'artifact ID');
  unique(plan.artifacts.map(a => a.path), 'artifact path');
  for (const artifact of plan.artifacts) safeRelative(artifact.path);
}
export function safeRelative(p) {
  if (!p || p.includes('\\') || p.includes('\0') || path.posix.isAbsolute(p) || p.split('/').some(x => !x || x === '.' || x === '..') || /^[A-Za-z]:/.test(p)) {
    throw new Error('Unsafe relative artifact path');
  }
  return p;
}
export function artifactBytes(root, artifact) {
  safeRelative(artifact.path);
  let current = fs.realpathSync(root);
  for (const part of artifact.path.split('/')) {
    current = path.join(current, part);
    if (fs.lstatSync(current).isSymbolicLink()) throw new Error('Symlink artifact path');
  }
  const stat = fs.statSync(current);
  if (!stat.isFile() || stat.size !== artifact.size || stat.size > 16777216) throw new Error('Artifact size/type mismatch');
  const bytes = fs.readFileSync(current);
  if (digest(bytes) !== artifact.sha256) throw new Error('Artifact digest mismatch');
  return bytes;
}
function pointer(value, p) {
  if (p === '') return { found: true, value };
  for (const raw of p.slice(1).split('/')) {
    const key = raw.replace(/~1/g, '/').replace(/~0/g, '~');
    if (Array.isArray(value) && !/^(0|[1-9][0-9]*)$/.test(key)) return { found: false };
    if (value === null || typeof value !== 'object' || !Object.hasOwn(value, key)) return { found: false };
    value = value[key];
  }
  return { found: true, value };
}
export function evaluate(plan, observations) {
  checkPlan(plan); checkSchema('self-test-observations', observations);
  const outcomes = plan.assertions.map(assertion => {
    const actual = pointer(observations.values, assertion.path);
    return { id: assertion.id, requirementId: assertion.requirementId,
      status: !actual.found ? 'BLOCKED' : equal(actual.value, assertion.expected) ? 'PASS' : 'FAIL',
      reason: !actual.found ? 'Missing required observation' : 'Canonical equality',
      expected: assertion.expected, ...(actual.found ? { actual: actual.value } : {}) };
  });
  const overall = outcomes.some(x => x.status === 'FAIL') ? 'FAIL' : outcomes.some(x => x.status === 'BLOCKED') ? 'BLOCKED' : 'PASS';
  return { schemaVersion: VERSION, claim: 'LAB_SELF_TEST_ONLY', planHash: hashJson(plan), observationsHash: hashJson(observations), overall, outcomes };
}
export function checkCatalog(catalog) {
  const schema = { '0.2.0': 'catalog-v2', '0.3.0': 'catalog-v3' }[catalog.schemaVersion] ?? 'catalog';
  checkSchema(schema, catalog);
  unique(catalog.vectors.map(v => v.id), 'vector ID');
  unique(catalog.vectors.map(v => v.requirementId), 'requirement ID');
  for (const v of catalog.vectors) {
    if (!v.id.startsWith(`${catalog.id}-V`) || !v.requirementId.startsWith(`${catalog.id}-R`)) throw new Error('Catalog ID namespace mismatch');
    if (v.origin === 'standard' && !/^https:\/\/github\.com\/[^/]+\/[^/]+\/blob\/[0-9a-f]{40}\//.test(v.reference)) throw new Error('Standard reference must pin a source commit');
  }
}
const ENVIRONMENTS = ['ITCVE-1', 'ITCVE-2'];
export function checkRepository() {
  const index = readJson(path.join(ROOT, 'programs/index.json'));
  const indexVersions = {
    '0.1.0': { schema: 'program-index', count: 4 },
    '0.2.0': { schema: 'program-index-v2', count: 6 },
    '0.3.0': { schema: 'program-index-v3', count: 7 },
    '0.4.0': { schema: 'program-index-v4', count: 8 }
  };
  const format = Object.hasOwn(indexVersions, index.schemaVersion) ? indexVersions[index.schemaVersion] : null;
  if (!format) throw new Error('Unknown program index version');
  checkSchema(format.schema, index);
  unique(index.programs.map(p => p.id), 'program ID');
  if (index.programs.length !== format.count) throw new Error('Incomplete registered program set');
  const catalogs = index.programs.map(p => readJson(path.join(ROOT, 'programs', p.id, p.version, 'catalog.json')));
  const version = fs.readFileSync(path.join(ROOT, 'VERSION'), 'utf8').trim();
  if (version !== RELEASE_VERSION || readJson(path.join(ROOT, 'package.json')).version !== RELEASE_VERSION) throw new Error('Laboratory version mismatch');
  // Validate retained catalogs as well as the current selection.
  for (const entry of index.programs) {
    for (const version of fs.readdirSync(path.join(ROOT, 'programs', entry.id)).filter(v => /^\d+\.\d+\.\d+$/.test(v))) {
      const catalog = readJson(path.join(ROOT, 'programs', entry.id, version, 'catalog.json'));
      checkCatalog(catalog);
      if (catalog.id !== entry.id || catalog.version !== version) throw new Error('Catalog path identity mismatch');
      if (!ENVIRONMENTS.includes(catalog.itcve.id)) throw new Error('Unknown environment');
      const environment = readJson(path.join(ROOT, 'itcves', catalog.itcve.id, catalog.itcve.version, 'profile.json'));
      if (environment.id !== catalog.itcve.id || environment.version !== catalog.itcve.version) throw new Error('Environment identity mismatch');
      for (const vector of catalog.vectors) {
        if (!vector.reference.startsWith('https://')) {
          safeRelative(vector.reference);
          if (!fs.existsSync(path.join(ROOT, vector.reference))) throw new Error(`Missing reference ${vector.reference}`);
        }
      }
    }
  }
  return {
    catalogs: catalogs.length,
    draftVectors: catalogs.reduce((n, c) => n + c.vectors.length, 0),
    executableSutVectors: catalogs.reduce((n, c) => n + c.vectors.filter(vector => vector.executable).length, 0)
  };
}
