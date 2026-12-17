import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import test, { after, beforeEach } from 'node:test'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { ControlCatalogueService } from '../src/modules/compliance/control-catalogue.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
const service = new ComplianceService(db as never, new DocumentStorage())
const catalogue = new ControlCatalogueService(db as never)
let fixtures: Fixtures
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(() => db.$disconnect())
const admin = () => fixtures.adminActor
const iso = () => ({ ...admin(), role: 'USER', complianceAccess: true })
const outsider = () => ({ ...admin(), role: 'USER', complianceAccess: false })
const control = (code: string) => db.complianceControl.findUniqueOrThrow({ where: { code } })
const createDocument = (documentCode: string, controlCodes: string[], supersedesId?: string) =>
  service.createDocument(
    {
      documentCode,
      controlCodes,
      supersedesId,
      type: 'PROCEDURE',
      title: documentCode,
      version: '1.0',
      ownerId: fixtures.admin.id,
    },
    iso(),
  )

test('control source and metadata share a revision and audit without resurrecting a cleared source', async () => {
  const original = await control('A.5.11')
  const evidenceSource = { moduleKey: 'barcode', description: '  Tra hồ sơ nhập kho.  ' } as const
  const input = { expectedRevision: 1, evidenceSource, titleVi: 'Thu hồi và tiếp nhận' }
  await assert.rejects(catalogue.update(original.id, input, iso()), ForbiddenException)
  const updated = await catalogue.update(original.id, input, admin())
  assert.deepEqual(updated.evidenceSource, {
    moduleKey: 'barcode',
    module: 'Nhập kho',
    route: '/barcode',
    description: 'Tra hồ sơ nhập kho.',
  })
  assert.equal(updated.titleVi, input.titleVi)
  assert.equal(updated.revision, 2)
  const row = await control(original.code)
  const where = { entityType: 'ComplianceControl', entityId: original.id }
  assert.equal(await db.auditLog.count({ where }), 1)
  assert.deepEqual((await db.auditLog.findFirstOrThrow({ where })).newValues, {
    id: original.id,
    code: original.code,
    theme: original.theme,
    title: original.title,
    titleVi: input.titleVi,
    sortOrder: original.sortOrder,
    revision: 2,
    evidenceSource: updated.evidenceSource,
  })
  await assert.rejects(catalogue.update(original.id, input, admin()), ConflictException)
  await catalogue.update(original.id, { ...input, expectedRevision: 2 }, admin())
  assert.deepEqual(await control(original.code), row)
  assert.equal(await db.auditLog.count({ where }), 1)
  const renamed = await catalogue.update(original.id, { expectedRevision: 2, title: 'Intake' }, admin())
  assert.deepEqual(renamed.evidenceSource, updated.evidenceSource)
  const cleared = await catalogue.update(original.id, { expectedRevision: 3, evidenceSource: null }, admin())
  assert.equal(cleared.evidenceSource, null)
  assert.equal(cleared.title, 'Intake')
  assert.equal((await service.catalogue(iso())).controls.find(item => item.id === original.id)?.evidenceSource, null)
})

test('document link revision changes only with a different set and rejects stale replacements', async () => {
  const doc = await createDocument('DOC-TOKEN', ['A.5.1', 'A.5.2'])
  await assert.rejects(service.updateDocument(doc.id, { controlCodes: [] }, iso()), BadRequestException)
  assert.equal(doc.controlLinksRevision, 1)
  const unchanged = await service.updateDocument(
    doc.id,
    {
      controlCodes: ['A.5.2', 'A.5.1', 'A.5.2'],
      expectedControlLinksRevision: 1,
    },
    iso(),
  )
  assert.equal(unchanged.controlLinksRevision, 1)
  assert.equal(unchanged.updatedAt.getTime(), doc.updatedAt.getTime())
  const updated = await service.updateDocument(
    doc.id,
    {
      title: 'Tên mới',
      controlCodes: ['A.5.2'],
      expectedControlLinksRevision: 1,
    },
    iso(),
  )
  assert.equal(updated.controlLinksRevision, 2)
  await assert.rejects(
    service.updateDocument(
      doc.id,
      {
        title: 'Không ghi',
        controlCodes: ['A.5.1'],
        expectedControlLinksRevision: 1,
      },
      iso(),
    ),
    ConflictException,
  )
  const metadataOnly = await service.updateDocument(doc.id, { title: 'Tên thứ hai' }, iso())
  assert.equal(metadataOnly.controlLinksRevision, 2)
  assert.deepEqual(metadataOnly.controls, [{ controlCode: 'A.5.2' }])
})

test('single link writes preserve other links and prevent stale PATCH after both PUT and DELETE', async () => {
  const target = await control('A.5.2')
  const doc = await createDocument('DOC-LINK', ['A.5.1'])
  const originalFile = await db.complianceDocumentFile.create({
    data: {
      documentId: doc.id,
      originalName: 'phiếu.txt',
      mimeType: 'text/plain',
      fileSize: 1,
      checksumSha256: '0'.repeat(64),
      storagePath: 'qa/fixture.txt',
      uploadedBy: fixtures.admin.id,
    },
  })
  const beforePut = await service.getDocument(doc.id, iso())
  const put = () => service.setDocumentControlLink(target.id, doc.id, true, iso())
  const remove = () => service.setDocumentControlLink(target.id, doc.id, false, iso())
  const stalePatch = (record: typeof beforePut) =>
    service.updateDocument(
      doc.id,
      {
        controlCodes: record.controls.map(link => link.controlCode),
        expectedControlLinksRevision: record.controlLinksRevision,
      },
      iso(),
    )
  assert.equal((await put()).controlLinksRevision, 2)
  await assert.rejects(stalePatch(beforePut), ConflictException)
  assert.equal((await put()).controlLinksRevision, 2)
  const beforeRemove = await service.getDocument(doc.id, iso())
  assert.deepEqual(beforeRemove.controls.map(link => link.controlCode).sort(), ['A.5.1', 'A.5.2'])
  assert.equal((await remove()).controlLinksRevision, 3)
  assert.equal((await remove()).controlLinksRevision, 3)
  await assert.rejects(stalePatch(beforeRemove), ConflictException)
  const final = await service.getDocument(doc.id, iso())
  assert.deepEqual(final.controls, [{ controlCode: 'A.5.1' }])
  assert.deepEqual(await db.complianceDocumentFile.findUnique({ where: { id: originalFile.id } }), originalFile)
  assert.equal(await db.auditLog.count({ where: { entityId: doc.id } }), 3)
})

test('evidence detail lists all linked statuses and file counts without exposing paths', async () => {
  const target = await control('A.5.1')
  const draft = await createDocument('DOC-A', [target.code])
  const withdrawn = await createDocument('DOC-B', [target.code])
  await service.withdrawDocument(withdrawn.id, { reason: 'Ngừng dùng' }, iso())
  await db.complianceDocumentFile.create({
    data: {
      documentId: draft.id,
      originalName: 'phiếu.txt',
      mimeType: 'text/plain',
      fileSize: 1,
      checksumSha256: '0'.repeat(64),
      storagePath: 'qa/private.txt',
      uploadedBy: fixtures.admin.id,
    },
  })
  const superseded = await createDocument('DOC-C', [target.code])
  const issued = await createDocument('DOC-D', [target.code], superseded.id)
  for (const doc of [superseded, issued]) {
    await db.complianceDocumentFile.create({
      data: {
        documentId: doc.id,
        originalName: 'proof.txt',
        mimeType: 'text/plain',
        fileSize: 1,
        checksumSha256: '1'.repeat(64),
        storagePath: 'qa/proof.txt',
        uploadedBy: fixtures.admin.id,
      },
    })
    await service.issueDocument(doc.id, { effectiveFrom: '2026-12-08', note: 'QA' }, iso())
  }
  await assert.rejects(service.getControlEvidence(target.id, { page: 1, limit: 1 }, outsider()), ForbiddenException)
  await assert.rejects(service.getControlEvidence(randomUUID(), { page: 1, limit: 1 }, iso()), NotFoundException)
  const first = await service.getControlEvidence(target.id, { page: 1, limit: 1 }, iso())
  const second = await service.getControlEvidence(target.id, { page: 2, limit: 1 }, iso())
  assert.equal(first.control.id, target.id)
  assert.equal(first.permissions.canEditSource, false)
  assert.equal(first.permissions.canManageDocuments, true)
  assert.equal(first.modules.length, 9)
  assert.equal(first.documents.total, 4)
  assert.equal(first.documents.data[0].id, draft.id)
  assert.equal(first.documents.data[0].fileCount, 1)
  assert.equal(second.documents.data[0].status, 'WITHDRAWN')
  assert.equal(second.documents.data[0].permissions.canEdit, false)
  const history = await service.getControlEvidence(target.id, { page: 2, limit: 2 }, admin())
  assert.deepEqual(
    history.documents.data.map(doc => doc.status),
    ['SUPERSEDED', 'ISSUED'],
  )
  for (const doc of [withdrawn, superseded, issued]) {
    for (const linked of [true, false])
      await assert.rejects(service.setDocumentControlLink(target.id, doc.id, linked, iso()), BadRequestException)
  }
  const current = (await service.catalogue(iso())).controls.find(row => row.id === target.id)!
  assert.deepEqual(current.documents.map(row => row.documentCode).sort(), ['DOC-A', 'DOC-D'])
  assert.doesNotMatch(JSON.stringify(first), /storagePath|qa\/private.txt/)
  await assert.rejects(service.setDocumentControlLink(target.id, withdrawn.id, false, iso()), BadRequestException)
  await assert.rejects(service.setDocumentControlLink(target.id, draft.id, false, outsider()), ForbiddenException)
})

test('read-only catalogue blocks source edits and leaves draft link management available', async () => {
  const target = await control('A.5.1')
  const doc = await createDocument('DOC-RO', [])
  const before = process.env.COMPLIANCE_CATALOGUE_READ_ONLY
  process.env.COMPLIANCE_CATALOGUE_READ_ONLY = 'true'
  try {
    await assert.rejects(
      catalogue.update(target.id, { expectedRevision: 1, evidenceSource: null }, admin()),
      ServiceUnavailableException,
    )
    const evidence = await service.getControlEvidence(target.id, { page: 1, limit: 20 }, admin())
    assert.equal(evidence.permissions.canEditSource, false)
    assert.ok(evidence.permissions.editSourceReason)
    assert.equal((await service.setDocumentControlLink(target.id, doc.id, true, iso())).linked, true)
  } finally {
    if (before === undefined) delete process.env.COMPLIANCE_CATALOGUE_READ_ONLY
    else process.env.COMPLIANCE_CATALOGUE_READ_ONLY = before
  }
})

test('at 1000 links a repeated PUT is harmless and adding another link is rejected atomically', async () => {
  const codes = Array.from({ length: 1001 }, (_, index) => `LIMIT-${String(index).padStart(4, '0')}`)
  await db.complianceControl.createMany({
    data: codes.map((code, sortOrder) => ({
      code,
      sortOrder,
      theme: 'TECHNOLOGICAL',
      title: code,
      titleVi: code,
    })),
  })
  const doc = await createDocument('DOC-LIMIT', codes.slice(0, 1000))
  const existing = await control(codes[0])
  const extra = await control(codes[1000])
  const audits = await db.auditLog.count()
  assert.equal((await service.setDocumentControlLink(existing.id, doc.id, true, iso())).controlLinksRevision, 1)
  await assert.rejects(service.setDocumentControlLink(extra.id, doc.id, true, iso()), BadRequestException)
  await assert.rejects(
    service.updateDocument(doc.id, { controlCodes: codes, expectedControlLinksRevision: 1 }, iso()),
    BadRequestException,
  )
  assert.equal((await service.getDocument(doc.id, iso())).controls.length, 1000)
  assert.equal(await db.auditLog.count(), audits)
  assert.equal((await service.setDocumentControlLink(existing.id, doc.id, false, iso())).controlLinksRevision, 2)
  assert.equal((await service.setDocumentControlLink(extra.id, doc.id, true, iso())).controlLinksRevision, 3)
  const saved = await service.getDocument(doc.id, iso())
  assert.equal(saved.controls.length, 1000)
  assert.ok(!saved.controls.some(link => link.controlCode === existing.code))
  assert.ok(saved.controls.some(link => link.controlCode === extra.code))
})

test('upload and remove bytes keep the document link token and full no-op PATCH adds no audit', async () => {
  const directory = await mkdtemp(join(tmpdir(), 'assetflow-evidence-bytes-'))
  const previous = process.env.STORAGE_PATH
  process.env.STORAGE_PATH = directory
  const storage = new DocumentStorage()
  if (previous === undefined) delete process.env.STORAGE_PATH
  else process.env.STORAGE_PATH = previous
  const files = new ComplianceService(db as never, storage)
  try {
    const doc = await createDocument('DOC-BYTES', ['A.5.1'])
    const bytes = Buffer.from('Bằng chứng trong QA')
    const uploaded = await files.addFile(
      doc.id,
      { originalname: 'proof.txt', buffer: bytes, size: bytes.length },
      iso(),
    )
    const stored = await db.complianceDocumentFile.findUniqueOrThrow({ where: { id: uploaded.id } })
    assert.deepEqual(await readFile(join(directory, stored.storagePath)), bytes)
    assert.equal((await files.getDocument(doc.id, iso())).controlLinksRevision, 1)
    const audits = await db.auditLog.count()
    const before = await files.getDocument(doc.id, iso())
    await files.updateDocument(
      doc.id,
      { title: doc.title, controlCodes: ['A.5.1', 'A.5.1'], expectedControlLinksRevision: 1 },
      iso(),
    )
    assert.deepEqual(await files.getDocument(doc.id, iso()), before)
    assert.equal(await db.auditLog.count(), audits)
    await files.removeFile(uploaded.id, iso())
    const saved = await files.getDocument(doc.id, iso())
    assert.equal(saved.controlLinksRevision, 1)
    assert.deepEqual(saved.controls, [{ controlCode: 'A.5.1' }])
    assert.deepEqual(saved.files, [])
  } finally {
    assert.equal(resolve(directory), directory)
    assert.ok(directory.startsWith(join(tmpdir(), 'assetflow-evidence-bytes-')))
    await rm(directory, { recursive: true, force: true })
  }
})
