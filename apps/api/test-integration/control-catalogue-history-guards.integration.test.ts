import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { ServiceUnavailableException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { ControlCatalogueService } from '../src/modules/compliance/control-catalogue.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { captureCatalogueSnapshot, readCatalogue } from '../src/modules/compliance/control-catalogue'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
const locks: { sql: string; values: unknown[] }[] = []
const traced = db.$extends({
  query: {
    async $allOperations({ operation, args, query }) {
      if (operation === '$queryRaw') {
        const statement = args as { sql?: string; values?: unknown[] }
        locks.push({ sql: statement.sql ?? '', values: statement.values ?? [] })
      }
      return query(args)
    },
  },
})
const service = new ComplianceService(traced as never, new DocumentStorage())
const catalogue = new ControlCatalogueService(db as never)
before(async () => {
  await db.$connect()
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
  locks.length = 0
})
after(async () => {
  await db.$disconnect()
})
const actor = () => fixtures.adminActor
const issue = { issuedAt: '2026-12-05', note: 'Phê duyệt' }
async function complete(id: string) {
  await db.soaEntry.createMany({
    data: (await readCatalogue(db)).map(control => ({
      soaVersionId: id,
      controlCode: control.code,
      decision: 'APPLICABLE',
      justification: 'Đã đánh giá',
    })),
  })
}
async function document(code: string, controls = ['A.5.1'], supersedesId?: string) {
  return service.createDocument(
    {
      documentCode: code,
      title: code,
      type: 'POLICY',
      version: '1',
      ownerId: fixtures.admin.id,
      controlCodes: controls,
      supersedesId,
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

test('SoA issuance locks all affected parents in stable ID order', async () => {
  const previousId = '00000000-0000-4000-8000-000000000001'
  const nextId = '00000000-0000-4000-8000-000000000002'
  for (const [id, version] of [
    [previousId, 'OLD'],
    [nextId, 'NEW'],
  ]) {
    await db.soaVersion.create({ data: { id, version, scope: 'All', createdBy: fixtures.admin.id } })
    await complete(id)
  }
  await service.issueSoaVersion(previousId, issue, actor())
  locks.length = 0
  await service.issueSoaVersion(nextId, issue, actor())
  assert.deepEqual(
    locks
      .filter(lock => lock.sql.includes('soa_versions') && lock.sql.includes('FOR UPDATE'))
      .map(lock => lock.values[0]),
    [previousId, nextId],
  )
})

test('invalid issued SoA history aborts supersession with no mutation or audit', async () => {
  const previous = await db.soaVersion.create({
    data: { version: 'BAD', scope: 'All', status: 'ISSUED', createdBy: fixtures.admin.id, catalogueSnapshot: {} },
  })
  const next = await service.createSoaVersion({ version: 'NEW', scope: 'All' }, actor())
  await complete(next.id)
  const before = await db.auditLog.count()
  await assert.rejects(service.issueSoaVersion(next.id, issue, actor()), ServiceUnavailableException)
  assert.equal((await db.soaVersion.findUniqueOrThrow({ where: { id: previous.id } })).status, 'ISSUED')
  assert.equal((await db.soaVersion.findUniqueOrThrow({ where: { id: next.id } })).status, 'DRAFT')
  assert.equal(await db.auditLog.count(), before)
})

test('summary uses the issued snapshot denominator after catalogue grows', async () => {
  await db.complianceControl.deleteMany()
  await catalogue.create({ code: 'CUSTOM', theme: 'PEOPLE', title: 'Custom', titleVi: 'Tùy chỉnh' }, actor())
  const version = await service.createSoaVersion({ version: 'ONE', scope: 'All' }, actor())
  await complete(version.id)
  await service.issueSoaVersion(version.id, issue, actor())
  await catalogue.create({ code: 'NEW', theme: 'PEOPLE', title: 'New', titleVi: 'Mới' }, actor())
  const summary = (await service.summary(actor())) as any
  assert.equal(summary.totalControls, 2)
  assert.equal(summary.soa.totalControls, 1)
  assert.equal(summary.soa.applicable, 1)
})

test('empty SoA snapshots fail catalogue references and summary safely', async () => {
  await db.soaVersion.create({
    data: {
      version: 'EMPTY',
      scope: 'All',
      status: 'ISSUED',
      createdBy: fixtures.admin.id,
      catalogueSnapshot: captureCatalogueSnapshot([]),
    },
  })
  await assert.rejects(service.catalogue(actor()), ServiceUnavailableException)
  await assert.rejects(service.summary(actor()), ServiceUnavailableException)
})

test('reference scans bound historical batches without truncating counts or corruption checks', async () => {
  const snapshot = captureCatalogueSnapshot(await readCatalogue(db))
  const versions = Array.from({ length: 123 }, (_, index) => ({
    id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`,
    version: `HISTORY-${index}`,
    scope: 'All',
    status: index % 2 ? ('ISSUED' as const) : ('SUPERSEDED' as const),
    createdBy: fixtures.admin.id,
    catalogueSnapshot: snapshot,
  }))
  await db.soaVersion.createMany({ data: versions })
  const reads: { take?: number; returned: number }[] = []
  const bounded = db.$extends({
    query: {
      soaVersion: {
        async findMany({ args, query }) {
          const rows = await query(args)
          reads.push({ take: args.take, returned: rows.length })
          return rows
        },
      },
    },
  })
  const reader = new ControlCatalogueService(bounded as never)
  const target = await db.complianceControl.findUniqueOrThrow({ where: { code: 'A.5.1' } })
  const detail = await reader.get(target.id, actor())
  assert.equal(detail.references.soaSnapshots, 123, 'References in every historical batch must be counted.')
  assert.ok(reads.length > 1, 'History must be streamed through multiple bounded database batches.')
  assert.ok(reads.every(read => Number.isInteger(read.take) && read.take! > 0 && read.take! <= 50))
  assert.ok(reads.every(read => read.returned <= 50))

  await db.soaVersion.update({ where: { id: versions.at(-1)!.id }, data: { catalogueSnapshot: {} } })
  const auditBefore = await db.auditLog.count()
  await assert.rejects(reader.get(target.id, actor()), ServiceUnavailableException)
  await assert.rejects(reader.delete(target.id, 1, actor()), ServiceUnavailableException)
  assert.equal(await db.auditLog.count(), auditBefore)
  assert.ok(await db.complianceControl.findUnique({ where: { id: target.id } }))
})

test('document create and update responses include current linked metadata', async () => {
  const created = (await document('DRAFT')) as any
  assert.deepEqual(
    created.controlMetadata.map((control: any) => control.code),
    ['A.5.1'],
  )
  const updated = (await service.updateDocument(
    created.id,
    { controlCodes: ['A.5.2'], expectedControlLinksRevision: created.controlLinksRevision },
    actor(),
  )) as any
  assert.deepEqual(
    updated.controlMetadata.map((control: any) => control.code),
    ['A.5.2'],
  )
})

test('document lifecycle mutation responses expose the captured linked metadata and permissions', async () => {
  for (const transition of ['issue', 'withdraw'] as const) {
    const draft = await document(`RESPONSE-${transition}`)
    await fakeFile(draft.id)
    const result = (
      transition === 'issue'
        ? await service.issueDocument(draft.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor())
        : await service.withdrawDocument(draft.id, { reason: 'Withdraw' }, actor())
    ) as any
    assert.deepEqual(result.controlMetadata, draft.controlMetadata)
    assert.deepEqual(result.catalogueSnapshot.controls, draft.controlMetadata)
    assert.equal(result.permissions.canEdit, false)
    assert.equal(result.permissions.canDelete, false)
  }
})

test('document supersession captures a draft source and preserves an issued source snapshot', async () => {
  for (const status of ['DRAFT', 'ISSUED']) {
    const source = await document(`SOURCE-${status}`)
    if (status === 'ISSUED') {
      await fakeFile(source.id)
      await service.issueDocument(source.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor())
    }
    const before = (await service.getDocument(source.id, actor())) as any
    const next = await document(`NEXT-${status}`, ['A.5.2'], source.id)
    await fakeFile(next.id)
    await service.issueDocument(next.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor())
    const after = (await service.getDocument(source.id, actor())) as any
    assert.equal(after.status, 'SUPERSEDED')
    assert.deepEqual(after.controlMetadata, before.controlMetadata)
    if (status === 'ISSUED') assert.deepEqual(after.catalogueSnapshot, before.catalogueSnapshot)
  }
})

test('mismatched historical document snapshots abort withdrawal and supersession atomically', async () => {
  const wrong = captureCatalogueSnapshot((await readCatalogue(db)).filter(control => control.code === 'A.5.2'))
  const source = await document('BAD-SOURCE')
  await db.complianceDocument.update({ where: { id: source.id }, data: { status: 'ISSUED', catalogueSnapshot: wrong } })
  const next = await document('NEXT', ['A.5.2'], source.id)
  await fakeFile(next.id)
  const before = await db.auditLog.count()
  await assert.rejects(
    service.withdrawDocument(source.id, { reason: 'Withdraw' }, actor()),
    ServiceUnavailableException,
  )
  await assert.rejects(
    service.issueDocument(next.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor()),
    ServiceUnavailableException,
  )
  assert.equal((await db.complianceDocument.findUniqueOrThrow({ where: { id: source.id } })).status, 'ISSUED')
  assert.equal((await db.complianceDocument.findUniqueOrThrow({ where: { id: next.id } })).status, 'DRAFT')
  assert.equal(await db.auditLog.count(), before)
})
