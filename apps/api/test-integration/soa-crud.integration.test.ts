import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException, ForbiddenException, NotFoundException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { readCatalogue } from '../src/modules/compliance/control-catalogue'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
let service: ComplianceService
before(async () => {
  await db.$connect()
  service = new ComplianceService(db as never, new DocumentStorage())
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
})
const operator = () => ({ ...fixtures.adminActor, role: 'IT', complianceAccess: true })
const create = (version = 'DRAFT-1') =>
  service.createSoaVersion({ version, scope: 'Phạm vi ban đầu', note: 'Ghi chú' }, fixtures.adminActor)
async function complete() {
  const soa = await create()
  await db.soaEntry.createMany({
    data: (await readCatalogue(db)).map(control => ({
      soaVersionId: soa.id,
      controlCode: control.code,
      decision: 'APPLICABLE',
      justification: 'Phạm vi kiểm thử',
    })),
  })
  return soa
}

test('SoA PATCH giữ quyết định, xóa note và audit trước/sau', async () => {
  const soa = await create()
  await service.upsertSoaEntry(
    soa.id,
    'A.5.1',
    { decision: 'APPLICABLE', justification: 'Cần áp dụng' },
    fixtures.adminActor,
  )
  const updated = await service.updateSoaVersion(soa.id, { version: 'DRAFT-2', note: null }, operator())
  assert.equal(updated.version, 'DRAFT-2')
  assert.equal(updated.scope, 'Phạm vi ban đầu')
  assert.equal(updated.note, null)
  assert.equal(await db.soaEntry.count({ where: { soaVersionId: soa.id } }), 1)
  const audit = await db.auditLog.findFirstOrThrow({ where: { entityId: soa.id, action: 'SOA_VERSION_UPDATED' } })
  assert.equal((audit.oldValues as any).version, 'DRAFT-1')
  assert.equal((audit.newValues as any).version, 'DRAFT-2')
})

test('SoA PATCH trùng version trả lỗi nghiệp vụ và không đổi phạm vi', async () => {
  const soa = await create()
  await create('EXISTS')
  await assert.rejects(
    service.updateSoaVersion(soa.id, { version: 'EXISTS', scope: 'Không được lưu' }, fixtures.adminActor),
    BadRequestException,
  )
  assert.equal((await service.getSoaVersion(soa.id, fixtures.adminActor)).scope, 'Phạm vi ban đầu')
})

test('quyền SoA khớp actor/trạng thái; mọi thao tác xóa mới chỉ Admin', async () => {
  const soa = await complete()
  assert.deepEqual((await service.getSoaVersion(soa.id, fixtures.adminActor)).permissions, {
    canEdit: true,
    canDelete: true,
  })
  const list = await service.listSoaVersions(operator())
  assert.equal(list[0].permissions.canEdit, true)
  assert.equal(list[0].permissions.canDelete, false)
  assert.ok(list[0].permissions.deleteReason)
  await assert.rejects(service.deleteSoaVersion(soa.id, operator()), ForbiddenException)
  await assert.rejects(service.removeSoaEntry(soa.id, 'A.5.1', operator()), ForbiddenException)
  await service.issueSoaVersion(soa.id, { issuedAt: '2026-12-04', note: 'Ban hành' }, fixtures.adminActor)
  const locked = await service.getSoaVersion(soa.id, fixtures.adminActor)
  assert.equal(locked.permissions.canEdit, false)
  assert.equal(locked.permissions.canDelete, false)
  assert.ok(locked.permissions.editReason)
  await assert.rejects(service.updateSoaVersion(soa.id, { scope: 'Sai' }, fixtures.adminActor), BadRequestException)
  await assert.rejects(service.removeSoaEntry(soa.id, 'A.5.1', fixtures.adminActor), BadRequestException)
  await assert.rejects(service.deleteSoaVersion(soa.id, fixtures.adminActor), BadRequestException)
})

test('gỡ quyết định làm thiếu 93, chặn ban hành, audit giữ quyết định trước xóa', async () => {
  const soa = await complete()
  assert.deepEqual(await service.removeSoaEntry(soa.id, 'A.5.1', fixtures.adminActor), { deleted: true })
  const detail = await service.getSoaVersion(soa.id, fixtures.adminActor)
  assert.equal(detail.entries.find(item => item.code === 'A.5.1')?.entry, null)
  await assert.rejects(
    service.issueSoaVersion(soa.id, { issuedAt: '2026-12-04', note: 'Thiếu' }, fixtures.adminActor),
    BadRequestException,
  )
  const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'SOA_ENTRY_DELETED', entityId: soa.id } })
  assert.equal((audit.oldValues as any).controlCode, 'A.5.1')
})

test('xóa SoA nháp xóa con và giữ cả audit cũ lẫn snapshot trước xóa', async () => {
  const soa = await complete()
  assert.deepEqual(await service.deleteSoaVersion(soa.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.soaVersion.count({ where: { id: soa.id } }), 0)
  assert.equal(await db.soaEntry.count({ where: { soaVersionId: soa.id } }), 0)
  assert.equal(await db.auditLog.count({ where: { action: 'SOA_VERSION_CREATED', entityId: soa.id } }), 1)
  const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'SOA_VERSION_DELETED', entityId: soa.id } })
  assert.equal((audit.oldValues as any).entries.length, 93)
  assert.deepEqual(audit.newValues, { deleted: true, entriesDeleted: 93 })
})

test('SoA mutation UUID không tồn tại trả 404', async () => {
  await assert.rejects(service.updateSoaVersion(randomUUID(), { scope: 'Mới' }, fixtures.adminActor), NotFoundException)
  await assert.rejects(service.deleteSoaVersion(randomUUID(), fixtures.adminActor), NotFoundException)
  const soa = await create()
  await assert.rejects(service.removeSoaEntry(soa.id, 'A.5.1', fixtures.adminActor), NotFoundException)
})

for (const operation of ['update', 'remove', 'delete'] as const) {
  test(`SoA race ${operation} với ban hành không ghi/xóa bản đã chốt hoặc trả lỗi Prisma`, async () => {
    const soa = await complete()
    const mutation =
      operation === 'update'
        ? () => service.updateSoaVersion(soa.id, { scope: 'Đã sửa trước ban hành' }, fixtures.adminActor)
        : operation === 'remove'
          ? () => service.removeSoaEntry(soa.id, 'A.5.1', fixtures.adminActor)
          : () => service.deleteSoaVersion(soa.id, fixtures.adminActor)
    const outcomes = await Promise.allSettled([
      service.issueSoaVersion(soa.id, { issuedAt: '2026-12-04', note: 'Race' }, fixtures.adminActor),
      mutation(),
    ])
    for (const outcome of outcomes)
      if (outcome.status === 'rejected')
        assert.ok(
          outcome.reason instanceof BadRequestException || outcome.reason instanceof NotFoundException,
          String(outcome.reason),
        )
    const current = await db.soaVersion.findUnique({ where: { id: soa.id }, include: { entries: true } })
    if (current?.status === 'ISSUED') {
      assert.equal(current.entries.length, 93)
      if (operation !== 'update') assert.equal(outcomes[1].status, 'rejected')
    }
  })
}

test('clone khóa snapshot nguồn; nguồn bị xóa trước khi lấy khóa trả 404 và không tạo bản rỗng', async () => {
  const source = await complete()
  let entered!: () => void
  let release!: () => void
  const waiting = new Promise<void>(resolve => {
    entered = resolve
  })
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  const delayedDb = new Proxy(db, {
    get(target, key) {
      if (key === '$transaction')
        return async (callback: any, ...options: any[]) => {
          entered()
          await released
          return target.$transaction(callback, ...options)
        }
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const delayed = new ComplianceService(delayedDb as never, new DocumentStorage())
  const result = delayed
    .createSoaVersion({ version: 'CLONE', scope: 'Clone', cloneFromId: source.id }, fixtures.adminActor)
    .then(
      () => null,
      error => error,
    )
  await waiting
  try {
    await db.soaVersion.delete({ where: { id: source.id } })
  } finally {
    release()
  }
  assert.ok((await result) instanceof NotFoundException)
  assert.equal(await db.soaVersion.count({ where: { version: 'CLONE' } }), 0)
})
