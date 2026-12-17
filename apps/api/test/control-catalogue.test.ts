import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { annexThemes } from '../src/modules/compliance/annex-a'

async function primitives() {
  const api = await import('../src/modules/compliance/control-catalogue').catch((error: NodeJS.ErrnoException) => {
    if (
      (error.code === 'MODULE_NOT_FOUND' || error.code === 'ERR_MODULE_NOT_FOUND') &&
      error.message.split('\n')[0].includes('/control-catalogue')
    )
      return null
    throw error
  })
  assert.ok(api, 'The runtime catalogue primitives must be implemented.')
  return api
}
const control = {
  id: 'a392eb3a-5d6d-4a5f-9d6f-48fbb9314f95',
  code: 'CTRL-A.1',
  theme: 'ORGANIZATIONAL' as const,
  title: 'Internal control',
  titleVi: 'Kiểm soát nội bộ',
  sortOrder: 0,
  revision: 1,
}

test('canonical_code_and_unicode_titles', async () => {
  const { normalizeControlCode, requiredControlTitle } = await primitives()
  assert.equal(normalizeControlCode(' ctrl-a.1 '), 'CTRL-A.1')
  assert.equal(normalizeControlCode('A'.repeat(80)), 'A'.repeat(80))
  for (const bad of ['A'.repeat(81), '', ' ', '.A', '_A', 'A B', 'Đ.1', 'ß', 'ı', 'A/1', null, undefined, 1, ['A']])
    assert.throws(() => normalizeControlCode(bad), BadRequestException)
  assert.equal(requiredControlTitle('  Kiểm soát nội bộ  '), 'Kiểm soát nội bộ')
  assert.equal(requiredControlTitle('🔒'.repeat(250)), '🔒'.repeat(250))
  for (const bad of ['🔒'.repeat(251), '', ' \n\t ', null, undefined, 3, { title: 'A' }])
    assert.throws(() => requiredControlTitle(bad), BadRequestException)
})

test('snapshot_is_detached_and_strict', async () => {
  const { captureCatalogueSnapshot, parseCatalogueSnapshot } = await primitives()
  const live = [{ ...control, evidenceSource: null }]
  const snapshot = captureCatalogueSnapshot(live, new Date('2026-12-05T02:00:00.000Z'))
  live[0].titleVi = 'Tên mới'
  live.push({ ...control, code: 'CTRL-A.2', evidenceSource: null })
  assert.equal(snapshot.controls.length, 1)
  assert.equal(snapshot.controls[0].titleVi, 'Kiểm soát nội bộ')
  assert.deepEqual(snapshot.provenance, { source: 'RUNTIME', capturedAt: '2026-12-05T02:00:00.000Z' })
  assert.deepEqual(snapshot.themes, annexThemes)
  const json = () => JSON.parse(JSON.stringify(snapshot))
  const parsed = parseCatalogueSnapshot(json())
  parsed.controls[0].title = 'Changed by reader'
  assert.equal(snapshot.controls[0].title, 'Internal control')
  const invalid: unknown[] = [
    null,
    {},
    [],
    { ...json(), version: 3 },
    { ...json(), controls: [live[0], live[0]] },
    { ...json(), provenance: { source: 'GUESSED_HISTORY', capturedAt: 'yesterday' } },
    { ...json(), themes: [] },
    { ...json(), controls: [{ ...control, evidenceSource: null, revision: 0 }] },
    { ...json(), controls: [{ ...control, evidenceSource: null, theme: 'UNKNOWN' }] },
  ]
  for (const field of ['id', 'code', 'theme', 'title', 'titleVi', 'sortOrder', 'revision']) {
    const broken = json()
    delete broken.controls[0][field]
    invalid.push(broken)
  }
  for (const value of invalid)
    assert.throws(() => parseCatalogueSnapshot(value as Prisma.JsonValue), ServiceUnavailableException)
  assert.equal(
    parseCatalogueSnapshot({ ...json(), controls: [] }).controls.length,
    0,
    'A document may have no linked controls.',
  )
  assert.equal(
    parseCatalogueSnapshot({
      ...json(),
      version: 1,
      controls: [control],
      provenance: { ...snapshot.provenance, source: 'MIGRATION_STATIC_20261205' },
    }).provenance.source,
    'MIGRATION_STATIC_20261205',
  )
})

test('ordering_appends_to_target_theme', async () => {
  const { orderCatalogue, nextControlSortOrder } = await primitives()
  const original = [
    { ...control, code: 'A.5.9', sortOrder: 8 },
    { ...control, code: 'A.5.10', sortOrder: 9 },
    { ...control, code: 'A.6.1', theme: 'PEOPLE' as const, sortOrder: 37 },
    { ...control, code: 'A.6.2', theme: 'PEOPLE' as const, sortOrder: 38 },
  ]
  assert.deepEqual(
    orderCatalogue([...original].reverse()).map(row => row.code),
    ['A.5.9', 'A.5.10', 'A.6.1', 'A.6.2'],
  )
  const moved = { ...original[0], theme: 'PEOPLE' as const, sortOrder: nextControlSortOrder(original, 'PEOPLE') }
  assert.equal(moved.sortOrder, 39)
  assert.deepEqual(
    orderCatalogue([moved, ...original.slice(1)]).map(row => row.code),
    ['A.5.10', 'A.6.1', 'A.6.2', 'A.5.9'],
  )
  assert.equal(nextControlSortOrder(original, 'PHYSICAL'), 0)
  assert.equal(original[0].sortOrder, 8, 'Ordering must not mutate caller metadata.')
})
