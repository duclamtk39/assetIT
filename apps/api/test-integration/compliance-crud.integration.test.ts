import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { captureCatalogueSnapshot } from '../src/modules/compliance/control-catalogue'
import { ListDocumentsQuery } from '../src/modules/compliance/compliance.dto'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
let service: ComplianceService
let storage: DocumentStorage
let storagePath: string
const previousStorage = process.env.STORAGE_PATH
const file = { originalname: 'evidence.txt', buffer: Buffer.from('approved evidence'), size: 17 }
before(async () => {
  await db.$connect()
  storagePath = await mkdtemp(join(tmpdir(), 'assetflow-compliance-crud-test-'))
  process.env.STORAGE_PATH = storagePath
  storage = new DocumentStorage()
  service = new ComplianceService(db as never, storage)
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
  if (previousStorage === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = previousStorage
  assert.ok(storagePath.startsWith(join(tmpdir(), 'assetflow-compliance-crud-test-')))
  await rm(storagePath, { recursive: true, force: true })
})
const operator = () => ({ ...fixtures.adminActor, role: 'IT', complianceAccess: true })
const create = (overrides = {}) =>
  service.createDocument(
    {
      documentCode: 'DOC-1',
      title: 'Tài liệu',
      type: 'POLICY',
      version: '1',
      ownerId: fixtures.admin.id,
      controlCodes: ['A.5.1'],
      ...overrides,
    },
    fixtures.adminActor,
  )
const bytes = async (id: string) => {
  const metadata = await db.complianceDocumentFile.findUniqueOrThrow({ where: { id } })
  return readFile(join(storagePath, metadata.storagePath))
}

test('PATCH một trường giữ liên kết, null-clear metadata tùy chọn và audit trước/sau', async () => {
  const doc = await create({
    summary: 'Tóm tắt',
    departmentId: fixtures.department.id,
    issuedAt: '2026-01-01',
    effectiveFrom: '2026-02-01',
    nextReviewAt: '2027-02-01',
  })
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  const renamed = await service.updateDocument(doc.id, { title: 'Đã sửa' }, operator())
  assert.equal(renamed.summary, 'Tóm tắt')
  assert.deepEqual(renamed.controls, [{ controlCode: 'A.5.1' }])
  assert.equal(renamed.files[0].id, uploaded.id)
  assert.equal(renamed.nextReviewAt?.toISOString().slice(0, 10), '2027-02-01')
  const cleared = await service.updateDocument(
    doc.id,
    { summary: null, departmentId: null, issuedAt: null, effectiveFrom: null, nextReviewAt: null },
    operator(),
  )
  for (const field of ['summary', 'departmentId', 'issuedAt', 'effectiveFrom', 'nextReviewAt'] as const)
    assert.equal(cleared[field], null)
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'COMPLIANCE_DOCUMENT_UPDATED', entityId: doc.id },
    orderBy: { id: 'desc' },
  })
  assert.equal((audit.oldValues as any).summary, 'Tóm tắt')
  assert.equal((audit.newValues as any).summary, null)
  assert.deepEqual(await bytes(uploaded.id), file.buffer)
  assert.deepEqual(
    (
      await service.updateDocument(
        doc.id,
        { controlCodes: [], expectedControlLinksRevision: doc.controlLinksRevision },
        fixtures.adminActor,
      )
    ).controls,
    [],
  )
})

test('PATCH kiểm tra ngày sau merge và rollback cả liên kết khi không hợp lệ', async () => {
  const doc = await create({ effectiveFrom: '2026-01-01', nextReviewAt: '2026-12-31' })
  await assert.rejects(
    service.updateDocument(
      doc.id,
      { effectiveFrom: '2027-01-01', controlCodes: [], expectedControlLinksRevision: doc.controlLinksRevision },
      fixtures.adminActor,
    ),
    BadRequestException,
  )
  await assert.rejects(
    service.updateDocument(doc.id, { nextReviewAt: '2025-01-01' }, fixtures.adminActor),
    BadRequestException,
  )
  const saved = await service.getDocument(doc.id, fixtures.adminActor)
  assert.equal(saved.effectiveFrom?.toISOString().slice(0, 10), '2026-01-01')
  assert.equal(saved.controls.length, 1)
})

test('ban hành kiểm tra ngày rà soát đã lưu sau merge với ngày hiệu lực mới', async () => {
  const doc = await create({ nextReviewAt: '2026-01-01' })
  await service.addFile(doc.id, file, fixtures.adminActor)
  await assert.rejects(
    service.issueDocument(doc.id, { effectiveFrom: '2026-02-01', note: 'Không hợp lệ' }, fixtures.adminActor),
    BadRequestException,
  )
  assert.equal((await service.getDocument(doc.id, fixtures.adminActor)).status, 'DRAFT')
})

test('permissions tài liệu theo actor, trạng thái và tài liệu kế nhiệm', async () => {
  const doc = await create()
  assert.deepEqual((await service.getDocument(doc.id, fixtures.adminActor)).permissions, {
    canEdit: true,
    canDelete: true,
  })
  const list = await service.listDocuments(new ListDocumentsQuery(), operator())
  assert.equal(list.data[0].permissions.canEdit, true)
  assert.equal(list.data[0].permissions.canDelete, false)
  assert.ok(list.data[0].permissions.deleteReason)
  await assert.rejects(service.deleteDocument(doc.id, operator()), ForbiddenException)
  await create({ documentCode: 'DOC-2', supersedesId: doc.id })
  const referenced = await service.getDocument(doc.id, fixtures.adminActor)
  assert.equal(referenced.permissions.canDelete, false)
  assert.ok(referenced.permissions.deleteReason)
  await assert.rejects(service.deleteDocument(doc.id, fixtures.adminActor), BadRequestException)
})

for (const status of ['ISSUED', 'SUPERSEDED', 'WITHDRAWN'] as const) {
  test(`không xóa tài liệu ${status}`, async () => {
    const doc = await create()
    await db.complianceDocument.update({
      where: { id: doc.id },
      data: { status, catalogueSnapshot: captureCatalogueSnapshot(doc.controlMetadata) },
    })
    const saved = await service.getDocument(doc.id, fixtures.adminActor)
    assert.equal(saved.permissions.canEdit, false)
    assert.equal(saved.permissions.canDelete, false)
    await assert.rejects(service.deleteDocument(doc.id, fixtures.adminActor), BadRequestException)
  })
}

test('DELETE xóa metadata, liên kết và đúng byte; giữ tệp tài liệu khác và audit', async () => {
  const doc = await create()
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  const own = await db.complianceDocumentFile.findUniqueOrThrow({ where: { id: uploaded.id } })
  const other = await create({ documentCode: 'DOC-OTHER' })
  const kept = await service.addFile(other.id, file, fixtures.adminActor)
  assert.deepEqual(await service.deleteDocument(doc.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.complianceDocument.count({ where: { id: doc.id } }), 0)
  assert.equal(await db.complianceDocumentControl.count({ where: { documentId: doc.id } }), 0)
  assert.equal(await db.complianceDocumentFile.count({ where: { documentId: doc.id } }), 0)
  await assert.rejects(readFile(join(storagePath, own.storagePath)), { code: 'ENOENT' })
  assert.deepEqual(await bytes(kept.id), file.buffer)
  const audit = await db.auditLog.findFirstOrThrow({
    where: { action: 'COMPLIANCE_DOCUMENT_DELETED', entityId: doc.id },
  })
  assert.equal((audit.oldValues as any).files[0].id, uploaded.id)
  assert.deepEqual(audit.newValues as any, { deleted: true, filesDeleted: 1, controlsDeleted: 1 })
  assert.equal(await db.auditLog.count({ where: { action: 'COMPLIANCE_DOCUMENT_CREATED', entityId: doc.id } }), 1)
})

test('audit lỗi rollback xóa metadata và không xóa byte', async () => {
  const doc = await create()
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  const failingDb = db.$extends({
    query: {
      auditLog: {
        async create() {
          throw new Error('QA audit unavailable')
        },
      },
    },
  })
  const failing = new ComplianceService(failingDb as never, storage)
  await assert.rejects(failing.deleteDocument(doc.id, fixtures.adminActor), /QA audit unavailable/)
  assert.equal((await service.getDocument(doc.id, fixtures.adminActor)).files[0].id, uploaded.id)
  assert.deepEqual(await bytes(uploaded.id), file.buffer)
})

test('lỗi cleanup sau commit giữ kết quả DELETE thành công và audit', async () => {
  const doc = await create()
  await service.addFile(doc.id, file, fixtures.adminActor)
  class UnavailableStorage extends DocumentStorage {
    override async remove() {
      throw new Error('QA storage unavailable')
    }
  }
  const failing = new ComplianceService(db as never, new UnavailableStorage())
  assert.deepEqual(await failing.deleteDocument(doc.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.complianceDocument.count({ where: { id: doc.id } }), 0)
  assert.equal(await db.auditLog.count({ where: { action: 'COMPLIANCE_DOCUMENT_DELETED', entityId: doc.id } }), 1)
})

test('gỡ tệp vẫn cho complianceAccess và lặp/xóa tài liệu đã mất trả 404', async () => {
  const doc = await create()
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  await service.removeFile(uploaded.id, operator())
  assert.equal((await service.getDocument(doc.id, fixtures.adminActor)).files.length, 0)
  await assert.rejects(service.deleteDocument(randomUUID(), fixtures.adminActor), NotFoundException)
  await assert.rejects(
    service.updateDocument(randomUUID(), { title: 'Đã mất' }, fixtures.adminActor),
    NotFoundException,
  )
})

for (const operation of ['delete', 'upload'] as const) {
  test(`race ${operation} tài liệu không để metadata/tệp mồ côi hoặc lỗi Prisma`, async () => {
    const storedBefore = (await readdir(storagePath, { recursive: true })).filter(path => path.endsWith('.txt')).sort()
    const doc = await create()
    const existing = await service.addFile(doc.id, file, fixtures.adminActor)
    const outcomes = await Promise.allSettled(
      operation === 'delete'
        ? [
            service.issueDocument(doc.id, { effectiveFrom: '2026-12-04', note: 'Race' }, fixtures.adminActor),
            service.deleteDocument(doc.id, fixtures.adminActor),
          ]
        : [service.deleteDocument(doc.id, fixtures.adminActor), service.addFile(doc.id, file, fixtures.adminActor)],
    )
    for (const result of outcomes)
      if (result.status === 'rejected')
        assert.ok(
          result.reason instanceof BadRequestException || result.reason instanceof NotFoundException,
          String(result.reason),
        )
    const current = await db.complianceDocument.findUnique({ where: { id: doc.id }, include: { files: true } })
    if (!current) {
      const old = await db.complianceDocumentFile.findUnique({ where: { id: existing.id } })
      assert.equal(old, null)
      const storedAfter = (await readdir(storagePath, { recursive: true })).filter(path => path.endsWith('.txt')).sort()
      assert.deepEqual(storedAfter, storedBefore)
      assert.equal(await db.complianceDocumentFile.count({ where: { documentId: doc.id } }), 0)
    } else {
      assert.equal(current.status, 'ISSUED')
      assert.equal(current.files.length, 1)
    }
  })
}
