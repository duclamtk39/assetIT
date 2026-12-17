import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, beforeEach } from 'node:test'
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { annexThemes, evidenceSources } from '../src/modules/compliance/annex-a'
import { captureCatalogueSnapshot, readCatalogue } from '../src/modules/compliance/control-catalogue'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
let compliance: ComplianceService
before(async () => {
  await db.$connect()
  compliance = new ComplianceService(db as never, new DocumentStorage())
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
})
const payload = { code: 'CTRL-1', theme: 'TECHNOLOGICAL', title: 'Control', titleVi: 'Kiểm soát' } as const
const iso = () => ({ ...fixtures.adminActor, role: 'IT', complianceAccess: true })
const outsider = () => ({ ...fixtures.adminActor, role: 'IT', complianceAccess: false })
async function catalogueService() {
  const module = await import('../src/modules/compliance/control-catalogue.service').catch(() => null)
  assert.equal(typeof module?.ControlCatalogueService, 'function', 'The catalogue CRUD service must be implemented')
  return new module!.ControlCatalogueService(db as never)
}
const auditCount = () => db.auditLog.count({ where: { entityType: 'ComplianceControl' } })

test('catalogue and summary use all 101 DB controls, dynamic evidence intersection and explicit permissions', async () => {
  await db.complianceControl.createMany({
    data: Array.from({ length: 8 }, (_, index) => ({
      ...payload,
      code: index === 7 ? 'C'.repeat(80) : `CUSTOM-${index}`,
      sortOrder: 93 + index,
    })),
  })
  const catalogue = await compliance.catalogue(iso())
  assert.equal(catalogue.controls.length, 101)
  assert.deepEqual(catalogue.themes, annexThemes)
  assert.equal((catalogue as any).permissions.canCreate, false)
  assert.ok((catalogue as any).permissions.createReason)
  for (const control of catalogue.controls as any[]) {
    assert.match(control.id, /^[0-9a-f-]{36}$/)
    assert.equal(control.revision, 1)
    assert.equal(control.permissions.canEdit, false)
    assert.equal(control.permissions.canDelete, false)
    assert.ok(control.permissions.editReason)
    assert.equal(control.references.total, 0)
  }
  assert.equal((await compliance.summary(iso())).totalControls, 101)
  const evidenceCode = Object.keys(evidenceSources)[0]
  await db.complianceControl.delete({ where: { code: evidenceCode } })
  const summary = await compliance.summary(iso())
  assert.equal(summary.totalControls, 100)
  assert.equal(summary.linkedEvidence, Object.keys(evidenceSources).length - 1)
})

test('Admin creates canonical unique control, deletes without references, preserves audit and reuses code with a new UUID', async () => {
  const service = await catalogueService()
  const created = await service.create({ ...payload, code: ' ctrl-1 ', title: '  Control  ' }, fixtures.adminActor)
  assert.equal(created.code, 'CTRL-1')
  assert.equal(created.title, 'Control')
  assert.equal(created.revision, 1)
  assert.deepEqual(created.references, { soaEntries: 0, soaSnapshots: 0, documents: 0, riskControls: 0, total: 0 })
  assert.deepEqual(created.permissions, { canEdit: true, canDelete: true })
  await assert.rejects(service.create({ ...payload, code: 'ctrl-1' }, fixtures.adminActor), ConflictException)
  assert.equal(await auditCount(), 1)
  assert.deepEqual(await service.delete(created.id, 1, fixtures.adminActor), { deleted: true })
  await assert.rejects(service.get(created.id, fixtures.adminActor), NotFoundException)
  const second = await service.create(payload, fixtures.adminActor)
  assert.notEqual(second.id, created.id)
  const audits = await db.auditLog.findMany({ where: { entityId: created.id }, orderBy: { createdAt: 'asc' } })
  assert.equal(audits.length, 2)
  assert.equal((audits[0].newValues as any).code, 'CTRL-1')
  assert.equal((audits[1].oldValues as any).id, created.id)
  assert.equal((audits[1].oldValues as any).revision, 1)
  assert.deepEqual(audits[1].newValues, { deleted: true })
})

test('ISO readers cannot write and actors outside ISO cannot read or write; denials have no audit', async () => {
  const service = await catalogueService()
  const row = await db.complianceControl.findUniqueOrThrow({ where: { code: 'A.5.1' } })
  const detail = await service.get(row.id, iso())
  assert.equal(detail.permissions.canEdit, false)
  assert.equal(detail.permissions.canDelete, false)
  assert.ok(detail.permissions.editReason)
  assert.ok(detail.permissions.deleteReason)
  for (const actor of [iso(), outsider()]) {
    await assert.rejects(service.create(payload, actor), ForbiddenException)
    await assert.rejects(service.update(row.id, { expectedRevision: 1, title: 'Denied' }, actor), ForbiddenException)
    await assert.rejects(service.delete(row.id, 1, actor), ForbiddenException)
  }
  await assert.rejects(service.get(row.id, outsider()), ForbiddenException)
  await assert.rejects(compliance.catalogue(outsider()), ForbiddenException)
  await assert.rejects(compliance.summary(outsider()), ForbiddenException)
  assert.equal(await auditCount(), 0)
  assert.equal((await db.complianceControl.findUniqueOrThrow({ where: { id: row.id } })).revision, 1)
})

test('PATCH keeps omitted/own undefined fields, increments only real changes and audits before/after UUID metadata', async () => {
  const service = await catalogueService()
  const created = await service.create(payload, fixtures.adminActor)
  const before = await db.complianceControl.findUniqueOrThrow({ where: { id: created.id } })
  const unchanged = await service.update(
    created.id,
    { expectedRevision: 1, theme: undefined, title: ' Control ', titleVi: undefined },
    fixtures.adminActor,
  )
  assert.equal(unchanged.revision, 1)
  assert.equal(unchanged.titleVi, payload.titleVi)
  assert.equal(await auditCount(), 1)
  assert.deepEqual(await db.complianceControl.findUniqueOrThrow({ where: { id: created.id } }), before)
  const changed = await service.update(created.id, { expectedRevision: 1, titleVi: 'Tên mới' }, fixtures.adminActor)
  assert.equal(changed.revision, 2)
  assert.equal(changed.title, payload.title)
  assert.equal(changed.code, payload.code)
  const audit = await db.auditLog.findFirstOrThrow({
    where: { entityId: created.id, action: 'COMPLIANCE_CONTROL_UPDATED' },
  })
  assert.equal((audit.oldValues as any).id, created.id)
  assert.equal((audit.oldValues as any).titleVi, payload.titleVi)
  assert.equal((audit.newValues as any).titleVi, 'Tên mới')
  assert.equal((audit.newValues as any).revision, 2)
  assert.equal(await auditCount(), 2)
})

test('service validates required fields, rejects immutable keys and stale/invalid revisions without partial writes', async () => {
  const service = await catalogueService()
  const created = await service.create(payload, fixtures.adminActor)
  for (const field of ['theme', 'title', 'titleVi'])
    for (const value of [null, '', '   ', 42])
      await assert.rejects(
        service.update(created.id, { expectedRevision: 1, [field]: value } as any, fixtures.adminActor),
        BadRequestException,
      )
  for (const field of ['code', 'id', 'revision', 'sortOrder', 'createdAt', 'updatedAt'])
    await assert.rejects(
      service.update(created.id, { expectedRevision: 1, [field]: created[field] } as any, fixtures.adminActor),
      BadRequestException,
    )
  for (const expectedRevision of [undefined, null, '1', 0, -1, 1.2]) {
    await assert.rejects(
      service.update(created.id, { expectedRevision } as any, fixtures.adminActor),
      BadRequestException,
    )
    await assert.rejects(service.delete(created.id, expectedRevision as any, fixtures.adminActor), BadRequestException)
  }
  await service.update(created.id, { expectedRevision: 1, title: 'Updated' }, fixtures.adminActor)
  await assert.rejects(service.update(created.id, { expectedRevision: 1 }, fixtures.adminActor), ConflictException)
  await assert.rejects(service.delete(created.id, 1, fixtures.adminActor), ConflictException)
  assert.equal((await service.get(created.id, fixtures.adminActor)).revision, 2)
  assert.equal(await auditCount(), 2)
  await assert.rejects(service.get(randomUUID(), fixtures.adminActor), NotFoundException)
  await assert.rejects(service.update(randomUUID(), { expectedRevision: 1 }, fixtures.adminActor), NotFoundException)
  await assert.rejects(service.delete(randomUUID(), 1, fixtures.adminActor), NotFoundException)
})

test('create and theme move append to target theme while same-theme edits preserve order', async () => {
  const service = await catalogueService()
  const first = await service.create(payload, fixtures.adminActor)
  const second = await service.create({ ...payload, code: 'CTRL-2' }, fixtures.adminActor)
  assert.equal(second.sortOrder, first.sortOrder + 1)
  const targetLast = await db.complianceControl.aggregate({ where: { theme: 'PEOPLE' }, _max: { sortOrder: true } })
  const moved = await service.update(first.id, { expectedRevision: 1, theme: 'PEOPLE' }, fixtures.adminActor)
  assert.equal(moved.sortOrder, targetLast._max.sortOrder! + 1)
  const renamed = await service.update(first.id, { expectedRevision: 2, title: 'Renamed' }, fixtures.adminActor)
  assert.equal(renamed.sortOrder, moved.sortOrder)
})

test('recovery flag keeps reads and locks Admin writes with503, permissions, and nonAdmin403', async () => {
  const service = await catalogueService()
  const row = await db.complianceControl.findFirstOrThrow()
  const previous = process.env.COMPLIANCE_CATALOGUE_READ_ONLY
  process.env.COMPLIANCE_CATALOGUE_READ_ONLY = 'true'
  try {
    const detail = await service.get(row.id, fixtures.adminActor)
    assert.equal(detail.permissions.canEdit, false)
    assert.equal(detail.permissions.canDelete, false)
    assert.ok(detail.permissions.editReason)
    const catalogue = await compliance.catalogue(fixtures.adminActor)
    assert.equal((catalogue as any).permissions.canCreate, false)
    assert.ok((catalogue as any).permissions.createReason)
    await assert.rejects(service.create(payload, fixtures.adminActor), ServiceUnavailableException)
    await assert.rejects(
      service.update(row.id, { expectedRevision: row.revision }, fixtures.adminActor),
      ServiceUnavailableException,
    )
    await assert.rejects(service.delete(row.id, row.revision, fixtures.adminActor), ServiceUnavailableException)
    await assert.rejects(service.create(payload, iso()), ForbiddenException)
    assert.equal((await compliance.summary(fixtures.adminActor)).totalControls, 93)
    assert.equal(await auditCount(), 0)
  } finally {
    if (previous === undefined) delete process.env.COMPLIANCE_CATALOGUE_READ_ONLY
    else process.env.COMPLIANCE_CATALOGUE_READ_ONLY = previous
  }
})

test('references count draft entries, historical snapshot-only membership, documents in every state and exact-case risk codes', async () => {
  const service = await catalogueService()
  const row = await db.complianceControl.findUniqueOrThrow({ where: { code: 'A.5.1' } })
  const snapshot = captureCatalogueSnapshot(await readCatalogue(db))
  await db.soaVersion.create({
    data: {
      version: 'DRAFT',
      scope: 'All',
      createdBy: fixtures.admin.id,
      entries: { create: { controlCode: row.code, decision: 'APPLICABLE', justification: 'Reason' } },
    },
  })
  for (const status of ['ISSUED', 'SUPERSEDED'] as const)
    await db.soaVersion.create({
      data: { version: status, scope: 'All', status, createdBy: fixtures.admin.id, catalogueSnapshot: snapshot },
    })
  for (const status of ['DRAFT', 'ISSUED', 'SUPERSEDED', 'WITHDRAWN'] as const)
    await db.complianceDocument.create({
      data: {
        documentCode: status,
        title: status,
        type: 'POLICY',
        version: '1',
        status,
        ownerId: fixtures.admin.id,
        createdBy: fixtures.admin.id,
        ...(status === 'DRAFT' ? {} : { catalogueSnapshot: snapshot }),
        controls: { create: { controlCode: row.code } },
      },
    })
  const assessment = await db.riskAssessment.create({
    data: {
      assessmentNo: 'CAT-1',
      title: 'Private assessment',
      scope: 'Private',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      startDate: new Date('2026-12-05'),
    },
  })
  await db.riskItem.create({
    data: {
      riskNo: 'CAT-RISK-1',
      assessmentId: assessment.id,
      title: 'Private risk',
      category: 'Private',
      scenario: 'Private',
      threat: 'Private',
      vulnerability: 'Private',
      likelihood: 1,
      impact: 1,
      inherentScore: 1,
      inherentLevel: 'LOW',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      controls: {
        create: [row.code, row.code.toLowerCase(), null].map(controlCode => ({
          controlCode,
          title: 'Private risk control',
        })),
      },
    },
  })
  const detail = await service.get(row.id, iso())
  assert.deepEqual(detail.references, { soaEntries: 1, soaSnapshots: 2, documents: 4, riskControls: 1, total: 8 })
  assert.equal(detail.permissions.canDelete, false)
  assert.ok(detail.permissions.deleteReason)
  assert.equal(JSON.stringify(detail).includes('Private'), false)
  assert.equal((await service.get(row.id, fixtures.adminActor)).permissions.canEdit, true)
  await assert.rejects(service.delete(row.id, row.revision, fixtures.adminActor), ConflictException)
  assert.equal(await auditCount(), 0)
  const catalogue = await compliance.catalogue(fixtures.adminActor)
  assert.equal((catalogue.controls.find(control => control.code === row.code) as any).references.total, 8)
})

test('invalid historical snapshot fails safe with503 and cannot permit a catalogue deletion', async () => {
  const service = await catalogueService()
  const row = await db.complianceControl.findFirstOrThrow()
  await db.soaVersion.create({
    data: { version: 'BROKEN', scope: 'All', status: 'ISSUED', createdBy: fixtures.admin.id, catalogueSnapshot: {} },
  })
  await assert.rejects(service.get(row.id, fixtures.adminActor), ServiceUnavailableException)
  await assert.rejects(service.delete(row.id, row.revision, fixtures.adminActor), ServiceUnavailableException)
  assert.equal(await db.complianceControl.count(), 93)
  assert.equal(await auditCount(), 0)
})
