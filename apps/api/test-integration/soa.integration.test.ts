import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException } from '@nestjs/common'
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

async function completeVersion(version: string) {
  const soa = await service.createSoaVersion({ version, scope: 'Kiểm thử đồng thời' }, fixtures.adminActor)
  await db.soaEntry.createMany({
    data: (await readCatalogue(db)).map(control => ({
      soaVersionId: soa.id,
      controlCode: control.code,
      decision: 'APPLICABLE',
      justification: 'Nội dung được phê duyệt',
    })),
  })
  return soa
}

test('SoA được ban hành trong lúc yêu cầu sửa đang chờ giữ nguyên quyết định đã chốt', async () => {
  const soa = await completeVersion('RACE-1')
  let entered!: () => void
  let release!: () => void
  const waiting = new Promise<void>(resolve => {
    entered = resolve
  })
  const released = new Promise<void>(resolve => {
    release = resolve
  })
  let held = false
  const delayedDb = db.$extends({
    query: {
      soaVersion: {
        async findUnique({ args, query }) {
          const result = await query(args)
          if (args.where.id === soa.id && !held) {
            held = true
            entered()
            await released
          }
          return result
        },
      },
    },
  })
  const delayed = new ComplianceService(delayedDb as never, new DocumentStorage())
  const result = delayed
    .upsertSoaEntry(
      soa.id,
      'A.5.1',
      {
        decision: 'EXCLUDED',
        justification: 'Không được ghi sau ban hành',
      },
      fixtures.adminActor,
    )
    .then(
      () => null,
      error => error,
    )
  await waiting
  try {
    await service.issueSoaVersion(soa.id, { issuedAt: '2026-12-04', note: 'Ban hành' }, fixtures.adminActor)
  } finally {
    release()
  }
  assert.ok((await result) instanceof BadRequestException)
  const entry = await db.soaEntry.findUniqueOrThrow({
    where: {
      soaVersionId_controlCode: { soaVersionId: soa.id, controlCode: 'A.5.1' },
    },
  })
  assert.equal(entry.decision, 'APPLICABLE')
  assert.equal(entry.justification, 'Nội dung được phê duyệt')
})

test('hai yêu cầu ban hành SoA đồng thời chỉ giữ một phiên bản hiện hành', async () => {
  const [a, b] = await Promise.all([completeVersion('RACE-A'), completeVersion('RACE-B')])
  await Promise.all(
    [a, b].map(soa =>
      service.issueSoaVersion(
        soa.id,
        {
          issuedAt: '2026-12-04',
          note: 'Ban hành đồng thời',
        },
        fixtures.adminActor,
      ),
    ),
  )
  const current = await db.soaVersion.findMany({ where: { status: 'ISSUED' } })
  assert.equal(current.length, 1)
  assert.equal(await db.soaVersion.count({ where: { status: 'SUPERSEDED' } }), 1)
})
