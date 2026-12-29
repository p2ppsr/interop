// SPDX-License-Identifier: Apache-2.0
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { digest, equal, hashJson, parseJson } from '../../../../src/json.mjs'
const read = (name) => readFileSync(new URL(name, import.meta.url))
export const dependencies = parseJson(read('package.json')).dependencies
const driver = hashJson(
  ['package.json', 'package-lock.json', 'run.mjs', 'verify.mjs'].map((name) => [
    name,
    digest(read(name)),
  ]),
)
export function receipt(data) {
  const payload = {
    schema: 'isi8-discovery@1',
    claim: 'LAB_SELF_TEST_ONLY',
    dependencies,
    driver,
    ...data,
  }
  return { payload, sha256: hashJson(payload) }
}
export function verify(report) {
  const { runtime, mongoVersion, elapsedMs, rows } = report.payload
  assert.ok(equal(report, receipt({ runtime, mongoVersion, elapsedMs, rows })))
  assert.match(runtime, /^v24\./)
  assert.equal(mongoVersion, '8.3.16')
  assert.ok(elapsedMs >= 301000)
  assert.ok(
    equal(
      rows.map((r) => r.amount),
      [1000, 2, 1],
    ),
  )
  const hosts = ['https://alpha.example', 'https://beta.example']
  const fresh = { hosts: [], trackers: 1, answers: 0 }
  const nobody = { hosts: [], result: 'error' }
  const found = { hosts, trackers: 1, answers: 1 }
  const contacted = { hosts, result: 'success' }
  for (const row of rows) {
    const { amount, beforeMs } = row
    assert.ok(beforeMs >= 0 && beforeMs < 300000)
    const ok = amount === 1
    const expected = {
      amount,
      adlog: [
        ['SLAP', 1],
        ['SHIP', amount],
        ['SLAP', amount],
        ['SHIP', amount],
        ['SLAP', amount],
      ],
      signedWithdrawals: 4,
      initial: ok ? found : fresh,
      posted: ok ? contacted : nobody,
      warmLookup: ok ? { ...found, trackers: 0 } : fresh,
      warmPost: ok ? contacted : nobody,
      beforeMs,
      cold: fresh,
      coldPost: nobody,
      retired: ok ? { hosts, trackers: 0, answers: 0 } : fresh,
      retiredPost: ok ? { hosts, result: 'error' } : nobody,
    }
    if (ok) {
      assert.ok(row.afterMs >= 300000 && row.afterMs <= elapsedMs)
      Object.assign(expected, { afterMs: row.afterMs, refresh: found, afterPost: nobody, next: fresh })
    }
    assert.ok(equal(row, expected), 'Unexpected signed advertisement or withdrawal observation')
  }
  return { verified: true, amounts: rows.length, elapsedMs }
}
if (import.meta.main) console.log(verify(parseJson(readFileSync(process.argv[2]))))
