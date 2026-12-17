import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException, ForbiddenException } from '@nestjs/common'
import type { Prisma } from '@prisma/client'
import { RisksService } from '../src/modules/risks/risks.service'
import { CreateRiskAssessmentDto, CreateRiskItemDto, ListRisksQuery } from '../src/modules/risks/risks.dto'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()

const risks = new RisksService(db as never)
let fixtures: Fixtures
let owner: { id: string; role: string; departmentId: string | null }
let assessmentId: string

before(async () => {
  await db.$connect()
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
  const user = await db.user.create({
    data: {
      employeeCode: `RISK-${fixtures.suffix}`,
      username: `risk-owner-${fixtures.suffix}`,
      fullName: 'Risk owner',
      email: `risk-owner-${fixtures.suffix}@example.test`,
      role: 'IT',
      departmentId: fixtures.department.id,
    },
  })
  owner = { id: user.id, role: user.role, departmentId: user.departmentId }
  const assessment = await risks.createAssessment(assessmentBody(), fixtures.adminActor)
  assessmentId = assessment.id
})
after(async () => {
  await db.$disconnect()
})

function assessmentBody(overrides: Partial<CreateRiskAssessmentDto> = {}) {
  return Object.assign(
    new CreateRiskAssessmentDto(),
    {
      title: 'Risk assessment',
      scope: 'IT operations',
      ownerId: owner.id,
      startDate: '2026-12-01',
    },
    overrides,
  )
}

function riskBody(overrides: Partial<CreateRiskItemDto> = {}) {
  return Object.assign(
    new CreateRiskItemDto(),
    {
      title: 'Service interruption',
      category: 'Operations',
      scenario: 'Service becomes unavailable',
      threat: 'Power loss',
      vulnerability: 'Single power supply',
      ownerId: owner.id,
      likelihood: 3,
      impact: 3,
      residualLikelihood: 1,
      residualImpact: 1,
      acceptanceRationale: 'Documented residual impact is within tolerance',
    },
    overrides,
  )
}

async function createRisk(overrides: Partial<CreateRiskItemDto> = {}) {
  return risks.createRisk(assessmentId, riskBody(overrides), owner)
}

async function createTreatment(riskId: string) {
  return risks.addTreatment(
    riskId,
    {
      title: 'Install redundant power',
      assigneeId: owner.id,
      dueDate: '2026-12-10',
    },
    owner,
  )
}

async function freezeRisk(riskId: string, status: 'ACCEPTED' | 'CLOSED') {
  await risks.reviewRisk(
    riskId,
    {
      decision: status === 'ACCEPTED' ? 'ACCEPT_RESIDUAL' : 'CLOSE',
      note: 'Independent review completed',
    },
    fixtures.adminActor,
  )
}

const isBadRequest = (error: unknown) => error instanceof BadRequestException && error.getStatus() === 400

function gate() {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, open: () => resolve() }
}

async function raceLockedRiskChange(
  riskId: string,
  data: Prisma.RiskItemUpdateInput,
  execute: (service: RisksService) => Promise<unknown>,
) {
  const changeReady = gate(),
    commitChange = gate(),
    operationReached = gate(),
    resumeRead = gate()
  let observed = false
  // Query hooks control ordering only; every read, write and lock still uses PostgreSQL.
  const gatedDb = db.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (
          !observed &&
          operation === '$queryRaw' &&
          ((args as { sql?: string }).sql ?? '').includes('risk_items') &&
          ((args as { sql?: string }).sql ?? '').includes('FOR UPDATE')
        ) {
          observed = true
          operationReached.open()
        }
        const result = await query(args)
        if (!observed && operation === 'findUnique' && ['RiskItem', 'RiskTreatmentAction'].includes(model ?? '')) {
          observed = true
          operationReached.open()
          await resumeRead.promise
        }
        return result
      },
    },
  })
  const change = db.$transaction(
    async tx => {
      await tx.$queryRaw`SELECT id FROM risk_items WHERE id = ${riskId}::uuid FOR UPDATE`
      await tx.riskItem.update({ where: { id: riskId }, data })
      changeReady.open()
      await commitChange.promise
    },
    { timeout: 20000 },
  )
  await changeReady.promise
  const outcome = execute(new RisksService(gatedDb as never)).then(
    value => ({ value, error: null }),
    (error: unknown) => ({ value: null, error }),
  )
  try {
    await operationReached.promise
    commitChange.open()
    await change
  } finally {
    commitChange.open()
    resumeRead.open()
  }
  return outcome
}

for (const operation of ['updateRisk', 'addControl', 'addTreatment', 'updateTreatment'] as const) {
  test(`race: ${operation} cannot mutate a concurrently finalized risk`, { timeout: 30000 }, async () => {
    const risk = await createRisk()
    const treatment = await createTreatment(risk.id)
    const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
    const result = await raceLockedRiskChange(risk.id, { status: 'CLOSED' }, service => {
      if (operation === 'updateRisk')
        return service.updateRisk(risk.id, { status: 'ASSESSED', title: 'Late edit' }, owner)
      if (operation === 'addControl')
        return service.addControl(risk.id, { title: 'Late UPS', status: 'PLANNED' }, owner)
      if (operation === 'addTreatment')
        return service.addTreatment(
          risk.id,
          {
            title: 'Late action',
            assigneeId: owner.id,
            dueDate: '2026-12-10',
          },
          owner,
        )
      return service.updateTreatment(treatment.id, { status: 'COMPLETED', outcome: 'Late completion' }, owner)
    })
    assert.ok(isBadRequest(result.error), `${operation} must reject after the concurrent closure commits`)
    assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, 'CLOSED')
    assert.equal(await db.riskControl.count({ where: { riskId: risk.id } }), 0)
    assert.equal(await db.riskTreatmentAction.count({ where: { riskId: risk.id } }), 1)
    assert.equal((await db.riskTreatmentAction.findUniqueOrThrow({ where: { id: treatment.id } })).status, 'PLANNED')
    assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
  })
}

for (const change of ['closure', 'critical residual'] as const) {
  test(
    `race: review validates the committed ${change} instead of a stale risk snapshot`,
    { timeout: 30000 },
    async () => {
      const risk = await createRisk()
      const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
      const data: Prisma.RiskItemUpdateInput =
        change === 'closure'
          ? { status: 'CLOSED' }
          : {
              residualLikelihood: 5,
              residualImpact: 5,
              residualScore: 25,
              residualLevel: 'CRITICAL',
            }
      const result = await raceLockedRiskChange(risk.id, data, service =>
        service.reviewRisk(
          risk.id,
          {
            decision: 'ACCEPT_RESIDUAL',
            note: 'Review while another decision is committing',
          },
          fixtures.adminActor,
        ),
      )
      assert.ok(isBadRequest(result.error), `review must reject after the concurrent ${change} commits`)
      const stored = await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })
      assert.equal(stored.status, change === 'closure' ? 'CLOSED' : 'IDENTIFIED')
      assert.equal(stored.residualLevel, change === 'closure' ? 'LOW' : 'CRITICAL')
      assert.equal(await db.riskReview.count({ where: { riskId: risk.id } }), 0)
      assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
    },
  )
}

for (const status of ['ACCEPTED', 'CLOSED'] as const) {
  test(`ordinary risk update cannot bypass reviews by setting ${status}`, async () => {
    const risk = await createRisk({ residualLikelihood: 5, residualImpact: 5, treatmentStrategy: 'ACCEPT' })
    const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
    await assert.rejects(() => risks.updateRisk(risk.id, { status }, fixtures.adminActor), isBadRequest)
    const stored = await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })
    assert.equal(stored.status, 'IDENTIFIED')
    assert.equal(stored.residualLevel, 'CRITICAL')
    assert.equal(await db.riskReview.count({ where: { riskId: risk.id } }), 0)
    assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
  })

  test(`${status} risk rejects edits from both its IT owner and an Admin`, async () => {
    const risk = await createRisk()
    await freezeRisk(risk.id, status)
    const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
    for (const actor of [owner, fixtures.adminActor]) {
      await assert.rejects(
        () =>
          risks.updateRisk(
            risk.id,
            {
              title: 'Changed after review',
              status: 'IDENTIFIED',
              residualLikelihood: 5,
              residualImpact: 5,
            },
            actor,
          ),
        isBadRequest,
      )
    }
    const stored = await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })
    assert.equal(stored.title, risk.title)
    assert.equal(stored.status, status)
    assert.equal(stored.residualLevel, 'LOW')
    assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
  })

  test(`${status} risk rejects a new control without writing a control or audit entry`, async () => {
    const risk = await createRisk()
    await freezeRisk(risk.id, status)
    const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
    await assert.rejects(
      () =>
        risks.addControl(
          risk.id,
          {
            title: 'Late control',
            status: 'PLANNED',
          },
          fixtures.adminActor,
        ),
      isBadRequest,
    )
    assert.equal(await db.riskControl.count({ where: { riskId: risk.id } }), 0)
    assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
  })

  test(`${status} risk cannot be reopened by completing an existing treatment`, async () => {
    const risk = await createRisk()
    const treatment = await createTreatment(risk.id)
    await freezeRisk(risk.id, status)
    const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
    await assert.rejects(
      () =>
        risks.updateTreatment(
          treatment.id,
          {
            status: 'COMPLETED',
            outcome: 'Installed and tested',
          },
          owner,
        ),
      isBadRequest,
    )
    const stored = await db.riskTreatmentAction.findUniqueOrThrow({ where: { id: treatment.id } })
    assert.equal(stored.status, 'PLANNED')
    assert.equal(stored.progress, 0)
    assert.equal(stored.outcome, null)
    assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, status)
    assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
  })
}

test('a completed treatment requires a non-whitespace effective outcome', async () => {
  const risk = await createRisk()
  const treatment = await createTreatment(risk.id)
  await assert.rejects(
    () =>
      risks.updateTreatment(
        treatment.id,
        {
          status: 'COMPLETED',
          outcome: ' \t\n ',
        },
        owner,
      ),
    isBadRequest,
  )
  assert.equal((await db.riskTreatmentAction.findUniqueOrThrow({ where: { id: treatment.id } })).status, 'PLANNED')
  assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, 'TREATMENT_PLANNED')
})

test('a completed treatment cannot have its existing outcome cleared with whitespace', async () => {
  const risk = await createRisk()
  const treatment = await createTreatment(risk.id)
  await risks.updateTreatment(treatment.id, { status: 'COMPLETED', outcome: 'Installed and tested' }, owner)
  await assert.rejects(() => risks.updateTreatment(treatment.id, { outcome: ' \t\n ' }, owner), isBadRequest)
  assert.equal(
    (await db.riskTreatmentAction.findUniqueOrThrow({ where: { id: treatment.id } })).outcome,
    'Installed and tested',
  )
})

test('valid open-risk edits, controls and treatment completion remain available', async () => {
  const risk = await createRisk()
  const updated = await risks.updateRisk(risk.id, { title: 'Updated service risk', status: 'ASSESSED' }, owner)
  assert.equal(updated.title, 'Updated service risk')
  assert.equal(updated.status, 'ASSESSED')
  const control = await risks.addControl(risk.id, { title: 'UPS', status: 'IMPLEMENTED' }, owner)
  assert.equal(control.riskId, risk.id)
  const treatment = await createTreatment(risk.id)
  const completed = await risks.updateTreatment(treatment.id, { status: 'COMPLETED', outcome: 'Tested UPS' }, owner)
  assert.equal(completed.progress, 100)
  assert.equal(completed.outcome, 'Tested UPS')
  assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, 'MONITORING')
})

test('risk reviews preserve independent Admin approval and reject critical residual risk', async () => {
  const risk = await createRisk()
  await assert.rejects(
    () =>
      risks.reviewRisk(
        risk.id,
        {
          decision: 'ACCEPT_RESIDUAL',
          note: 'IT approval attempt',
        },
        owner,
      ),
    ForbiddenException,
  )
  const owned = await createRisk({ ownerId: fixtures.admin.id })
  await assert.rejects(
    () =>
      risks.reviewRisk(
        owned.id,
        {
          decision: 'ACCEPT_RESIDUAL',
          note: 'Self approval attempt',
        },
        fixtures.adminActor,
      ),
    ForbiddenException,
  )
  const critical = await createRisk({ residualLikelihood: 5, residualImpact: 5 })
  await assert.rejects(
    () =>
      risks.reviewRisk(
        critical.id,
        {
          decision: 'ACCEPT_RESIDUAL',
          note: 'Critical approval attempt',
        },
        fixtures.adminActor,
      ),
    isBadRequest,
  )
  await freezeRisk(risk.id, 'ACCEPTED')
  await freezeRisk(risk.id, 'CLOSED')
  const reviews = await db.riskReview.findMany({ where: { riskId: risk.id }, orderBy: { createdAt: 'asc' } })
  assert.deepEqual(
    reviews.map(review => review.decision),
    ['ACCEPT_RESIDUAL', 'CLOSE'],
  )
  assert.equal(await db.auditLog.count({ where: { entityId: risk.id, action: 'RISK_REVIEWED' } }), 2)
  assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, 'CLOSED')
})

test('closed risk rejects every later review without reopening or extending its audit history', async () => {
  const risk = await createRisk()
  await freezeRisk(risk.id, 'CLOSED')
  const auditCount = await db.auditLog.count({ where: { entityId: risk.id } })
  for (const decision of ['ACCEPT_RESIDUAL', 'CLOSE'] as const) {
    await assert.rejects(
      () =>
        risks.reviewRisk(
          risk.id,
          {
            decision,
            note: 'Attempt another decision after closure',
          },
          fixtures.adminActor,
        ),
      isBadRequest,
    )
  }
  assert.equal((await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })).status, 'CLOSED')
  assert.equal(await db.riskReview.count({ where: { riskId: risk.id } }), 1)
  assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), auditCount)
})

test('category drill-down finds risks whose category alone contains the search text', async () => {
  const match = await createRisk({ category: 'BackupCategoryUnique' })
  await createRisk({ category: 'Networking' })
  const result = await risks.listRisks(Object.assign(new ListRisksQuery(), { search: 'backupcategoryunique' }), owner)
  assert.deepEqual(
    result.data.map(risk => risk.id),
    [match.id],
  )
  assert.equal(result.meta.total, 1)
})

for (const field of ['assetIds', 'incidentIds'] as const) {
  test(`service rejects null ${field} as a bad request before any risk is persisted`, async () => {
    await assert.rejects(() => createRisk({ [field]: null } as never), isBadRequest)
    assert.equal(await db.riskItem.count(), 0)
  })
}

test('service rejects null methodology as a bad request before persisting an assessment', async () => {
  await assert.rejects(
    () => risks.createAssessment(assessmentBody({ methodology: null } as never), owner),
    isBadRequest,
  )
  assert.equal(await db.riskAssessment.count(), 1)
})
