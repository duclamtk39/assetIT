import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException, ServiceUnavailableException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { ControlCatalogueService } from '../src/modules/compliance/control-catalogue.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { captureCatalogueSnapshot, readCatalogue } from '../src/modules/compliance/control-catalogue'
import { annexThemes } from '../src/modules/compliance/annex-a'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
let service: ComplianceService
let catalogue: ControlCatalogueService
before(async () => {
  await db.$connect()
  service = new ComplianceService(db as never, new DocumentStorage())
  catalogue = new ControlCatalogueService(db as never)
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
})
const actor = () => fixtures.adminActor
const issue = { issuedAt: '2026-12-05', note: 'Phê duyệt' }
const custom = { code: 'CUSTOM-1', theme: 'PEOPLE', title: 'Custom', titleVi: 'Tùy chỉnh' } as const
const draft = (version: string) => service.createSoaVersion({ version, scope: 'All' }, actor())
async function complete(id: string) {
  await db.soaEntry.createMany({
    data: (await readCatalogue(db)).map(control => ({
      soaVersionId: id,
      controlCode: control.code,
      decision: 'APPLICABLE',
      justification: 'Đã đánh giá',
    })),
    skipDuplicates: true,
  })
}
async function document(code: string, controls: string[] = []) {
  return service.createDocument(
    {
      documentCode: code,
      title: code,
      type: 'POLICY',
      version: '1',
      ownerId: fixtures.admin.id,
      controlCodes: controls,
    },
    actor(),
  )
}
async function fakeFile(documentId: string) {
  await db.complianceDocumentFile.create({
    data: {
      documentId,
      uploadedBy: fixtures.admin.id,
      originalName: 'policy.pdf',
      mimeType: 'application/pdf',
      fileSize: 4,
      checksumSha256: 'a'.repeat(64),
      storagePath: 'test/policy.pdf',
    },
  })
}

test('existing and new drafts expose the entire current catalogue including 80-character custom codes', async () => {
  const old = await draft('OLD')
  for (let index = 0; index < 8; index++)
    await catalogue.create({ ...custom, code: index === 7 ? 'C'.repeat(80) : `CUSTOM-${index}` }, actor())
  const fresh = await draft('NEW')
  for (const version of [old, fresh]) {
    const detail = (await service.getSoaVersion(version.id, actor())) as any
    assert.equal(detail.entries.length, 101)
    assert.deepEqual(detail.themes, annexThemes)
    assert.equal(detail.entries.find((row: any) => row.code === 'C'.repeat(80)).entry, null)
  }
  await service.upsertSoaEntry(
    old.id,
    'C'.repeat(80),
    { decision: 'EXCLUDED', justification: 'Không áp dụng' },
    actor(),
  )
  assert.equal(
    (await db.soaEntry.findFirstOrThrow({ where: { soaVersionId: old.id, controlCode: 'C'.repeat(80) } })).decision,
    'EXCLUDED',
  )
  await service.removeSoaEntry(old.id, 'C'.repeat(80), actor())
  assert.equal(await db.soaEntry.count({ where: { soaVersionId: old.id } }), 0)
})

test('issuance requires decisions and nonblank reasons for the nonempty live set then captures metadata atomically', async () => {
  const version = await draft('COMPLETE')
  await complete(version.id)
  const added = await catalogue.create(custom, actor())
  const beforeAudit = await db.auditLog.count()
  await assert.rejects(service.issueSoaVersion(version.id, issue, actor()), BadRequestException)
  assert.equal(await db.auditLog.count(), beforeAudit)
  assert.equal((await db.soaVersion.findUniqueOrThrow({ where: { id: version.id } })).status, 'DRAFT')
  await db.soaEntry.create({
    data: { soaVersionId: version.id, controlCode: added.code, decision: 'EXCLUDED', justification: '   ' },
  })
  await assert.rejects(service.issueSoaVersion(version.id, issue, actor()), BadRequestException)
  await service.upsertSoaEntry(version.id, added.code, { decision: 'EXCLUDED', justification: 'Lý do đầy đủ' }, actor())
  await service.issueSoaVersion(version.id, issue, actor())
  const row = await db.soaVersion.findUniqueOrThrow({ where: { id: version.id } })
  const snapshot = row.catalogueSnapshot as any
  assert.equal(snapshot.version, 2)
  assert.equal(snapshot.provenance.source, 'RUNTIME')
  assert.equal(snapshot.controls.length, 94)
  assert.deepEqual(snapshot.controls, await readCatalogue(db))
  assert.deepEqual(snapshot.themes, annexThemes)
})

test('an empty live catalogue cannot be issued and a small valid catalogue has no invariant of 93', async () => {
  await db.complianceControl.deleteMany()
  const version = await draft('SMALL')
  await assert.rejects(service.issueSoaVersion(version.id, issue, actor()), BadRequestException)
  await catalogue.create(custom, actor())
  await complete(version.id)
  await service.issueSoaVersion(version.id, issue, actor())
  assert.equal(((await service.getSoaVersion(version.id, actor())) as any).entries.length, 1)
})

test('issued and superseded SoAs use captured metadata and clone uses current metadata without changing its source', async () => {
  await db.complianceControl.deleteMany()
  const first = await catalogue.create(custom, actor())
  const source = await draft('SOURCE')
  await complete(source.id)
  await service.issueSoaVersion(source.id, issue, actor())
  const frozen = (await service.getSoaVersion(source.id, actor())) as any
  const stored = await db.soaVersion.findUniqueOrThrow({ where: { id: source.id }, include: { entries: true } })
  await catalogue.update(
    first.id,
    { expectedRevision: 1, title: 'Renamed', titleVi: 'Tên mới', theme: 'PHYSICAL' },
    actor(),
  )
  const added = await catalogue.create({ ...custom, code: 'CUSTOM-2' }, actor())
  const clone = await service.createSoaVersion({ version: 'CLONE', scope: 'All', cloneFromId: source.id }, actor())
  const detail = (await service.getSoaVersion(clone.id, actor())) as any
  assert.equal(detail.entries.length, 2)
  assert.equal(detail.entries.find((row: any) => row.code === first.code).title, 'Renamed')
  assert.equal(detail.entries.find((row: any) => row.code === first.code).entry.justification, 'Đã đánh giá')
  assert.equal(detail.entries.find((row: any) => row.code === added.code).entry, null)
  assert.deepEqual(await service.getSoaVersion(source.id, actor()), frozen)
  assert.deepEqual(
    await db.soaVersion.findUniqueOrThrow({ where: { id: source.id }, include: { entries: true } }),
    stored,
  )
  await complete(clone.id)
  await service.issueSoaVersion(clone.id, issue, actor())
  const superseded = (await service.getSoaVersion(source.id, actor())) as any
  assert.equal(superseded.status, 'SUPERSEDED')
  assert.deepEqual(superseded.entries, frozen.entries)
  assert.deepEqual(superseded.themes, frozen.themes)
  assert.deepEqual(superseded.catalogueSnapshot, frozen.catalogueSnapshot)
})

test('missing or malformed historical snapshots fail safely rather than falling back to live metadata', async () => {
  const version = await db.soaVersion.create({
    data: { version: 'BAD', scope: 'All', status: 'ISSUED', createdBy: fixtures.admin.id, catalogueSnapshot: {} },
  })
  await assert.rejects(service.getSoaVersion(version.id, actor()), ServiceUnavailableException)
  await assert.rejects(service.listSoaVersions(actor()), ServiceUnavailableException)
  await assert.rejects(
    service.createSoaVersion({ version: 'BAD-CLONE', scope: 'All', cloneFromId: version.id }, actor()),
    ServiceUnavailableException,
  )
  const doc = await db.complianceDocument.create({
    data: {
      documentCode: 'BAD',
      title: 'Bad',
      version: '1',
      type: 'POLICY',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      status: 'WITHDRAWN',
      catalogueSnapshot: {},
    },
  })
  await assert.rejects(service.getDocument(doc.id, actor()), ServiceUnavailableException)
  await assert.rejects(service.listDocuments({}, actor()), ServiceUnavailableException)
})

test('document issue and draft withdrawal capture only linked metadata and every nonDraft keeps its history', async () => {
  const first = await catalogue.create(custom, actor())
  const linked = await document('LINKED', [first.code])
  const withdrawn = await document('WITHDRAWN', [first.code])
  const draftDetail = (await service.getDocument(linked.id, actor())) as any
  assert.deepEqual(draftDetail.controls, [{ controlCode: first.code }])
  assert.equal(draftDetail.controlMetadata[0].title, 'Custom')
  await fakeFile(linked.id)
  await service.issueDocument(linked.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor())
  await service.withdrawDocument(withdrawn.id, { reason: 'Rút bản nháp' }, actor())
  const snapshots = new Map<string, unknown>()
  for (const row of [linked, withdrawn]) {
    const snapshot = ((await service.getDocument(row.id, actor())) as any).catalogueSnapshot
    assert.equal(snapshot.controls.length, 1)
    assert.equal(snapshot.controls[0].code, first.code)
    assert.equal(snapshot.provenance.source, 'RUNTIME')
    snapshots.set(row.id, snapshot)
  }
  await catalogue.update(first.id, { expectedRevision: 1, title: 'Changed', theme: 'TECHNOLOGICAL' }, actor())
  for (const row of [linked, withdrawn]) {
    const detail = (await service.getDocument(row.id, actor())) as any
    assert.deepEqual(detail.catalogueSnapshot, snapshots.get(row.id))
    assert.equal(detail.controlMetadata[0].title, 'Custom')
  }
  await service.withdrawDocument(linked.id, { reason: 'Rút bản ban hành' }, actor())
  assert.deepEqual(((await service.getDocument(linked.id, actor())) as any).catalogueSnapshot, snapshots.get(linked.id))
})

test('documents without links may leave draft with a valid empty snapshot', async () => {
  const row = await document('NO-LINKS')
  await service.withdrawDocument(row.id, { reason: 'Không dùng' }, actor())
  const detail = (await service.getDocument(row.id, actor())) as any
  assert.deepEqual(detail.controlMetadata, [])
  assert.deepEqual(detail.catalogueSnapshot.controls, [])
})

test('historical document metadata comes from its own valid snapshot, including migration provenance', async () => {
  const control = (await readCatalogue(db))[0]
  const snapshot = captureCatalogueSnapshot([control])
  snapshot.provenance.source = 'MIGRATION_STATIC_20261205'
  const doc = await db.complianceDocument.create({
    data: {
      documentCode: 'HISTORY',
      title: 'History',
      version: '1',
      type: 'POLICY',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      status: 'SUPERSEDED',
      catalogueSnapshot: snapshot,
      controls: { create: { controlCode: control.code } },
    },
  })
  await catalogue.update(control.id, { expectedRevision: 1, title: 'Live changed' }, actor())
  const detail = (await service.getDocument(doc.id, actor())) as any
  assert.deepEqual(detail.controlMetadata, [control])
  assert.deepEqual(detail.catalogueSnapshot, snapshot)
})
