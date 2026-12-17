import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { captureCatalogueSnapshot } from '../src/modules/compliance/control-catalogue'
import { ListDocumentsQuery } from '../src/modules/compliance/compliance.dto'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
let service: ComplianceService
let storagePath: string
const originalStoragePath = process.env.STORAGE_PATH
const isBadRequest = (error: unknown) => error instanceof BadRequestException
const file = { originalname: 'evidence.txt', buffer: Buffer.from('approved evidence'), size: 17 }

before(async () => {
  await db.$connect()
  storagePath = await mkdtemp(join(tmpdir(), 'assetflow-compliance-test-'))
  process.env.STORAGE_PATH = storagePath
  service = new ComplianceService(db as never, new DocumentStorage())
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
  if (originalStoragePath === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = originalStoragePath
  assert.equal(resolve(storagePath), storagePath)
  assert.ok(storagePath.startsWith(join(tmpdir(), 'assetflow-compliance-test-')))
  await rm(storagePath, { recursive: true, force: true })
})

const createDocument = (overrides = {}) =>
  service.createDocument(
    {
      documentCode: 'ISO-QA-01',
      title: 'Tài liệu kiểm thử',
      type: 'POLICY',
      version: '1.0',
      ownerId: fixtures.admin.id,
      controlCodes: ['A.5.1'],
      ...overrides,
    },
    fixtures.adminActor,
  )

for (const status of ['ISSUED', 'SUPERSEDED', 'WITHDRAWN'] as const) {
  test(`tài liệu ${status} giữ nguyên nội dung và tệp khi có yêu cầu sửa`, async () => {
    const doc = await createDocument()
    const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
    await db.complianceDocument.update({
      where: { id: doc.id },
      data: { status, catalogueSnapshot: captureCatalogueSnapshot(doc.controlMetadata) },
    })
    await assert.rejects(
      service.updateDocument(
        doc.id,
        { title: 'Sửa sau phê duyệt', controlCodes: [], expectedControlLinksRevision: doc.controlLinksRevision },
        fixtures.adminActor,
      ),
      isBadRequest,
    )
    await assert.rejects(
      service.addFile(doc.id, { ...file, originalname: 'new.txt' }, fixtures.adminActor),
      isBadRequest,
    )
    const current = await service.getDocument(doc.id, fixtures.adminActor)
    assert.equal(current.title, 'Tài liệu kiểm thử')
    assert.deepEqual(current.controls, [{ controlCode: 'A.5.1' }])
    assert.deepEqual(
      current.files.map(item => item.id),
      [uploaded.id],
    )
  })
}

test('tài liệu nháp vẫn sửa được nội dung và tải lên hoặc gỡ tệp', async () => {
  const doc = await createDocument()
  const updated = await service.updateDocument(
    doc.id,
    { title: 'Nội dung mới', controlCodes: ['A.8.1'], expectedControlLinksRevision: doc.controlLinksRevision },
    fixtures.adminActor,
  )
  assert.equal(updated.title, 'Nội dung mới')
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  await service.removeFile(uploaded.id, fixtures.adminActor)
  assert.equal((await service.getDocument(doc.id, fixtures.adminActor)).files.length, 0)
})

test('chủ sở hữu không tồn tại bị từ chối bằng lỗi nghiệp vụ trước khi tạo hồ sơ', async () => {
  await assert.rejects(createDocument({ ownerId: randomUUID() }), isBadRequest)
  assert.equal(await db.complianceDocument.count(), 0)
})

test('sửa chủ sở hữu không tồn tại không làm thay đổi metadata hoặc kiểm soát', async () => {
  const doc = await createDocument()
  await assert.rejects(
    service.updateDocument(
      doc.id,
      {
        ownerId: randomUUID(),
        title: 'Sai chủ sở hữu',
        controlCodes: [],
        expectedControlLinksRevision: doc.controlLinksRevision,
      },
      fixtures.adminActor,
    ),
    isBadRequest,
  )
  const current = await service.getDocument(doc.id, fixtures.adminActor)
  assert.equal(current.title, doc.title)
  assert.equal(current.controls.length, 1)
})

test('tài khoản ngừng hoạt động không được giao làm chủ tài liệu', async () => {
  await db.user.update({ where: { id: fixtures.admin.id }, data: { status: 'INACTIVE' } })
  await assert.rejects(createDocument(), isBadRequest)
})

test('phòng ban không tồn tại và tài liệu bị thay thế không tồn tại đều trả lỗi nghiệp vụ', async () => {
  await assert.rejects(createDocument({ departmentId: randomUUID() }), isBadRequest)
  await assert.rejects(createDocument({ supersedesId: randomUUID() }), isBadRequest)
  assert.equal(await db.complianceDocument.count(), 0)
})

const pause = () => {
  let resume!: () => void
  const promise = new Promise<void>(resolve => {
    resume = resolve
  })
  return { promise, resume }
}

for (const operation of ['metadata', 'upload', 'remove'] as const) {
  test(`ban hành trong lúc ${operation} đang chờ không cho sửa hồ sơ đã chốt`, async () => {
    const doc = await createDocument()
    const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
    const storedBefore = (await readdir(storagePath, { recursive: true })).sort()
    const entered = pause()
    const released = pause()
    let held = false
    const delayedDb = db.$extends({
      query: {
        async $queryRaw({ args, query }) {
          const sql = (args as { sql?: string }).sql || ''
          if (operation === 'metadata' && sql.includes('compliance_documents') && sql.includes('FOR UPDATE') && !held) {
            held = true
            entered.resume()
            await released.promise
          }
          return query(args)
        },
        complianceDocument: {
          async findUnique({ args, query }) {
            const result = await query(args)
            if (operation !== 'remove' && args.where.id === doc.id && !held) {
              held = true
              entered.resume()
              await released.promise
            }
            return result
          },
        },
        complianceDocumentFile: {
          async findUnique({ args, query }) {
            const result = await query(args)
            if (operation === 'remove' && args.where.id === uploaded.id && !held) {
              held = true
              entered.resume()
              await released.promise
            }
            return result
          },
        },
      },
    })
    const delayed = new ComplianceService(delayedDb as never, new DocumentStorage())
    const change =
      operation === 'metadata'
        ? delayed.updateDocument(
            doc.id,
            { title: 'Không được ghi', controlCodes: [], expectedControlLinksRevision: doc.controlLinksRevision },
            fixtures.adminActor,
          )
        : operation === 'upload'
          ? delayed.addFile(doc.id, { ...file, originalname: 'late.txt' }, fixtures.adminActor)
          : delayed.removeFile(uploaded.id, fixtures.adminActor)
    const result = change.then(
      () => null,
      error => error,
    )
    await entered.promise
    try {
      await service.issueDocument(doc.id, { effectiveFrom: '2026-12-04', note: 'Ban hành' }, fixtures.adminActor)
    } finally {
      released.resume()
    }
    assert.ok(isBadRequest(await result))
    const current = await service.getDocument(doc.id, fixtures.adminActor)
    assert.equal(current.status, 'ISSUED')
    assert.equal(current.title, doc.title)
    assert.deepEqual(
      current.files.map(item => item.id),
      [uploaded.id],
    )
    assert.deepEqual(current.controls, [{ controlCode: 'A.5.1' }])
    if (operation === 'upload') assert.deepEqual((await readdir(storagePath, { recursive: true })).sort(), storedBefore)
  })
}

test('ban hành kiểm tra lại tệp sau khi tệp cuối bị gỡ giữa hai thao tác', async () => {
  const doc = await createDocument()
  const uploaded = await service.addFile(doc.id, file, fixtures.adminActor)
  const entered = pause()
  const released = pause()
  let held = false
  const delayedDb = db.$extends({
    query: {
      complianceDocumentFile: {
        async count({ args, query }) {
          const result = await query(args)
          if (!held) {
            held = true
            entered.resume()
            await released.promise
          }
          return result
        },
      },
    },
  })
  const delayed = new ComplianceService(delayedDb as never, new DocumentStorage())
  const result = delayed
    .issueDocument(doc.id, { effectiveFrom: '2026-12-04', note: 'Ban hành' }, fixtures.adminActor)
    .then(
      () => null,
      error => error,
    )
  await entered.promise
  try {
    await service.removeFile(uploaded.id, fixtures.adminActor)
  } finally {
    released.resume()
  }
  assert.ok(isBadRequest(await result))
  assert.equal((await service.getDocument(doc.id, fixtures.adminActor)).status, 'DRAFT')
})

test('bộ lọc đến hạn rà soát chỉ lấy tài liệu đang ban hành và khớp số đếm', async () => {
  const issued = await createDocument({ nextReviewAt: '2020-01-01' })
  await db.complianceDocument.update({
    where: { id: issued.id },
    data: { status: 'ISSUED', catalogueSnapshot: captureCatalogueSnapshot(issued.controlMetadata) },
  })
  await createDocument({ documentCode: 'DRAFT-DUE', nextReviewAt: '2020-01-01' })
  const withdrawn = await createDocument({ documentCode: 'WITHDRAWN-DUE', nextReviewAt: '2020-01-01' })
  await db.complianceDocument.update({
    where: { id: withdrawn.id },
    data: { status: 'WITHDRAWN', catalogueSnapshot: captureCatalogueSnapshot(withdrawn.controlMetadata) },
  })
  const query = Object.assign(new ListDocumentsQuery(), { reviewDue: true })
  const list = await service.listDocuments(query, fixtures.adminActor)
  assert.deepEqual(
    list.data.map(item => item.id),
    [issued.id],
  )
  assert.equal(list.total, (await service.summary(fixtures.adminActor)).reviewDue)
  const contradictory = await service.listDocuments(Object.assign(query, { status: 'WITHDRAWN' }), fixtures.adminActor)
  assert.equal(contradictory.total, 0)
})
