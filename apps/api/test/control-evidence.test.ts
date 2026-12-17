import 'reflect-metadata'
import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ServiceUnavailableException, ValidationPipe } from '@nestjs/common'
import { annexThemes } from '../src/modules/compliance/annex-a'
import { CreateControlDto, UpdateControlDto, UpdateDocumentDto } from '../src/modules/compliance/compliance.dto'
import { captureCatalogueSnapshot, parseCatalogueSnapshot } from '../src/modules/compliance/control-catalogue'

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const patchControl = (body: object): Promise<UpdateControlDto> =>
  pipe.transform({ expectedRevision: 1, ...body }, { type: 'body', metatype: UpdateControlDto })
const patchDocument = (body: object): Promise<UpdateDocumentDto> =>
  pipe.transform(body, { type: 'body', metatype: UpdateDocumentDto })

const control = {
  id: 'a392eb3a-5d6d-4a5f-9d6f-48fbb9314f95',
  code: 'A.5.13',
  theme: 'ORGANIZATIONAL' as const,
  title: 'Labelling of information',
  titleVi: 'Gắn nhãn thông tin',
  sortOrder: 12,
  revision: 1,
}
const source = { moduleKey: 'barcode', module: 'Nhập kho', route: '/barcode', description: 'Tra nhãn tài sản.' }
const capturedAt = '2026-12-08T02:00:00.000Z'

test('control DTOs accept a nullable source with up to 1,000 Unicode characters', async () => {
  const evidenceSource = { moduleKey: 'assets', description: '🔒'.repeat(1000) }
  const patch = await patchControl({
    evidenceSource: { ...evidenceSource, description: '  ' + evidenceSource.description },
  })
  assert.deepEqual(patch.evidenceSource, evidenceSource)
  assert.equal((await patchControl({ evidenceSource: null })).evidenceSource, null)
  assert.equal((await patchControl({})).evidenceSource, undefined)
  const { code, theme, title, titleVi } = control
  const created = await pipe.transform(
    { code, theme, title, titleVi, evidenceSource },
    { type: 'body', metatype: CreateControlDto },
  )
  assert.deepEqual(created.evidenceSource, evidenceSource)
})

test('control editing rejects unsupported locations, non-text descriptions and extra fields', async () => {
  for (const evidenceSource of [
    [],
    'assets',
    { moduleKey: '/assets', description: 'tra cứu' },
    { moduleKey: 'constructor', description: 'tra cứu' },
    { moduleKey: 'assets', description: 'tra cứu', route: '/settings' },
    { moduleKey: 'assets', description: '🔒'.repeat(1001) },
    { moduleKey: 'assets', description: '   \t\n' },
    { moduleKey: 'assets', description: 'có\0NUL' },
    { moduleKey: 'assets', description: '<b>HTML</b>' },
    { moduleKey: 'assets', description: 'https://example.test/lookup' },
    { moduleKey: 'assets', description: 123 },
  ]) {
    await assert.rejects(() => patchControl({ evidenceSource }), BadRequestException)
  }
})

test('new snapshots retain the resolved source or explicit null', () => {
  const live = { ...control, evidenceSource: { ...source } }
  const snapshot = captureCatalogueSnapshot(
    [live, { ...control, id: 'fd515ade-270d-4827-92ed-1f341dcc57b5', code: 'A.5.14', evidenceSource: null }],
    new Date(capturedAt),
  )
  assert.equal(snapshot.version, 2)
  live.evidenceSource.description = 'Mô tả mới'
  assert.equal(snapshot.version === 2 && snapshot.controls[0].evidenceSource?.description, source.description)
  assert.equal(snapshot.version === 2 && snapshot.controls[1].evidenceSource, null)
})

test('snapshot reader retains v1 metadata and a retired v2 route', () => {
  const base = { provenance: { source: 'RUNTIME' as const, capturedAt }, themes: annexThemes }
  const v1 = { ...base, version: 1, controls: [control] }
  assert.deepEqual(parseCatalogueSnapshot(v1), v1)
  const oldSource = { ...source, moduleKey: 'old-barcode', module: 'Nhãn cũ', route: '/old-barcode' }
  const v2 = { ...base, version: 2, controls: [{ ...control, evidenceSource: oldSource }] }
  assert.deepEqual(parseCatalogueSnapshot(v2), v2)
  assert.throws(() => parseCatalogueSnapshot({ ...v2, controls: [control] }), ServiceUnavailableException)
  for (const route of ['//example.test', 'javascript:alert(1)', '/a/../b', '/a?mode=edit', '/a\\b'])
    assert.throws(
      () => parseCatalogueSnapshot({ ...v2, controls: [{ ...control, evidenceSource: { ...oldSource, route } }] }),
      ServiceUnavailableException,
    )
})

test('document PATCH requires an integer link revision when replacing codes', async () => {
  for (const expectedControlLinksRevision of [undefined, null, '1', 0, 1.2, 2147483648]) {
    await assert.rejects(() => patchDocument({ controlCodes: [], expectedControlLinksRevision }), BadRequestException)
  }
  assert.equal(
    (await patchDocument({ controlCodes: [], expectedControlLinksRevision: 1 })).expectedControlLinksRevision,
    1,
  )
  assert.equal((await patchDocument({ title: 'Tiêu đề mới' })).controlCodes, undefined)
})
