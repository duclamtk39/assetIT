import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { BadRequestException, ForbiddenException, NotFoundException, ValidationPipe } from '@nestjs/common'
import { Prisma } from '@prisma/client'
import { randomUUID } from 'node:crypto'
import { RisksService } from '../src/modules/risks/risks.service'
import {
  CreateRiskAssessmentDto,
  CreateRiskItemDto,
  ListRiskAssessmentsQuery,
  ListRisksQuery,
  UpdateRiskAssessmentDto,
  UpdateRiskItemDto,
  UpdateRiskTreatmentDto,
} from '../src/modules/risks/risks.dto'
import { createFixtures, createReadyAsset, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const risks = new RisksService(db as never)
let fixtures: Fixtures
let owner: { id: string; role: string; departmentId: string | null }
let other: typeof owner
let assessmentId: string
before(async () => {
  await db.$connect()
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
  const user = await db.user.create({
    data: {
      employeeCode: `R-${fixtures.suffix}`,
      username: `r-${fixtures.suffix}`,
      fullName: 'Risk owner',
      email: `r-${fixtures.suffix}@example.test`,
      role: 'IT',
      departmentId: fixtures.department.id,
    },
  })
  owner = { id: user.id, role: user.role, departmentId: user.departmentId }
  const colleague = await db.user.create({
    data: {
      employeeCode: `R2-${fixtures.suffix}`,
      username: `r2-${fixtures.suffix}`,
      fullName: 'Other IT',
      email: `r2-${fixtures.suffix}@example.test`,
      role: 'IT',
      departmentId: fixtures.department.id,
    },
  })
  other = { id: colleague.id, role: colleague.role, departmentId: colleague.departmentId }
  assessmentId = (
    await risks.createAssessment(
      Object.assign(new CreateRiskAssessmentDto(), {
        title: 'Assessment',
        scope: 'IT systems',
        ownerId: owner.id,
        approverId: fixtures.admin.id,
        departmentId: fixtures.department.id,
        startDate: '2026-12-01',
        targetDate: '2026-12-20',
      }),
      owner,
    )
  ).id
})
after(async () => {
  await db.$disconnect()
})
function riskBody(extra: Partial<CreateRiskItemDto> = {}) {
  return Object.assign(
    new CreateRiskItemDto(),
    {
      title: 'Risk',
      category: 'Operations',
      scenario: 'Power loss',
      threat: 'Outage',
      vulnerability: 'Single supply',
      likelihood: 3,
      impact: 3,
      residualLikelihood: 1,
      residualImpact: 1,
      acceptanceRationale: 'Within tolerance',
      ownerId: owner.id,
      departmentId: fixtures.department.id,
    },
    extra,
  )
}
const createRisk = (extra: Partial<CreateRiskItemDto> = {}) => risks.createRisk(assessmentId, riskBody(extra), owner)
const treatment = (riskId: string) =>
  risks.addTreatment(
    riskId,
    { title: 'Install UPS', description: 'Plan', assigneeId: owner.id, dueDate: '2026-12-12' },
    owner,
  )
const bad = (error: unknown) => error instanceof BadRequestException && error.getStatus() === 400
function implemented(name: string) {
  assert.equal(
    typeof (risks as unknown as Record<string, unknown>)[name],
    'function',
    `${name} CRUD operation must exist`,
  )
}
function gate() {
  let open!: () => void
  const promise = new Promise<void>(resolve => {
    open = resolve
  })
  return { promise, open }
}
async function raceAssessmentChange(
  change: (tx: Prisma.TransactionClient) => Promise<unknown>,
  action: (service: RisksService) => Promise<unknown>,
) {
  const locked = gate(),
    release = gate(),
    reached = gate(),
    resume = gate()
  let observed = false
  const client = db.$extends({
    query: {
      async $allOperations({ model, operation, args, query }) {
        if (
          !observed &&
          operation === '$queryRaw' &&
          ((args as { sql?: string }).sql ?? '').includes('risk_assessments') &&
          ((args as { sql?: string }).sql ?? '').includes('FOR UPDATE')
        ) {
          observed = true
          reached.open()
        }
        const value = await query(args)
        if (!observed && operation === 'findUnique' && model === 'RiskAssessment') {
          observed = true
          reached.open()
          await resume.promise
        }
        return value
      },
    },
  })
  const changing = db.$transaction(
    async tx => {
      await tx.$queryRaw`SELECT id FROM risk_assessments WHERE id = ${assessmentId}::uuid FOR UPDATE`
      await change(tx)
      locked.open()
      await release.promise
    },
    { timeout: 20000 },
  )
  await locked.promise
  const pending = action(new RisksService(client as never)).then(
    value => ({ value, error: null }),
    (error: unknown) => ({ value: null, error }),
  )
  try {
    await reached.promise
    release.open()
    await changing
  } finally {
    release.open()
    resume.open()
  }
  return pending
}

test('draft assessment PATCH validates dates and independence after merge, preserves identity and clears nullable fields', async () => {
  implemented('updateAssessment')
  await assert.rejects(() => risks.updateAssessment(assessmentId, { startDate: '2026-12-25' }, owner), bad)
  await assert.rejects(() => risks.updateAssessment(assessmentId, { ownerId: fixtures.admin.id }, owner), bad)
  const before = await risks.getAssessment(assessmentId, owner)
  const updated = await risks.updateAssessment(
    assessmentId,
    { title: 'Updated', description: null, approverId: null, departmentId: null, targetDate: null },
    owner,
  )
  assert.equal(updated.id, assessmentId)
  assert.equal(updated.assessmentNo, before.assessmentNo)
  assert.equal(updated.scope, 'IT systems')
  assert.equal(updated.approverId, null)
  assert.equal(updated.departmentId, null)
  assert.equal(updated.targetDate, null)
  const log = await db.auditLog.findFirstOrThrow({
    where: { entityId: assessmentId, action: 'RISK_ASSESSMENT_UPDATED' },
  })
  assert.equal((log.oldValues as Record<string, unknown>).title, 'Assessment')
  assert.equal((log.newValues as Record<string, unknown>).title, 'Updated')
})

test('assessment DELETE is Admin-only, keeps audit, and rejects reviews or child risks', async () => {
  implemented('deleteAssessment')
  await assert.rejects(() => risks.deleteAssessment(assessmentId, owner), ForbiddenException)
  const risk = await createRisk()
  await assert.rejects(() => risks.deleteAssessment(assessmentId, fixtures.adminActor), bad)
  implemented('deleteRisk')
  await risks.deleteRisk(risk.id, fixtures.adminActor)
  await risks.reviewAssessment(assessmentId, { decision: 'SUBMIT', note: 'Review' }, owner)
  await risks.reviewAssessment(assessmentId, { decision: 'RETURN_FOR_CHANGES', note: 'Fix' }, fixtures.adminActor)
  await assert.rejects(() => risks.deleteAssessment(assessmentId, fixtures.adminActor), bad)
  const empty = await risks.createAssessment(
    Object.assign(new CreateRiskAssessmentDto(), {
      title: 'Empty',
      scope: 'IT',
      ownerId: owner.id,
      startDate: '2026-12-01',
    }),
    owner,
  )
  assert.deepEqual(await risks.deleteAssessment(empty.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.riskAssessment.count({ where: { id: empty.id } }), 0)
  assert.equal(await db.auditLog.count({ where: { entityId: empty.id } }), 2)
})

test('risk PATCH preserves omitted asset/incident links, replaces arrays and clears optional fields', async () => {
  const a = await createReadyAsset(fixtures, `A-${fixtures.suffix}`)
  const b = await createReadyAsset(fixtures, `B-${fixtures.suffix}`)
  const now = new Date()
  const incident = await db.incident.create({
    data: {
      incidentNo: `I-${fixtures.suffix}`,
      title: 'Power outage',
      category: 'POWER',
      priority: 'P3',
      impact: 'LOW',
      urgency: 'LOW',
      description: 'Outage',
      reporterName: 'Test',
      createdBy: owner.id,
      detectedAt: now,
      slaResponseDueAt: now,
      slaResolutionDueAt: now,
    },
  })
  const risk = await createRisk({ assetIds: [a.id], incidentIds: [incident.id] })
  const titleOnly = await risks.updateRisk(risk.id, { title: 'Renamed' }, owner)
  assert.deepEqual(
    titleOnly.assets.map(link => link.assetId),
    [a.id],
  )
  assert.deepEqual(
    titleOnly.incidents.map(link => link.incidentId),
    [incident.id],
  )
  const updated = await risks.updateRisk(
    risk.id,
    {
      assetIds: [b.id, b.id],
      incidentIds: [],
      departmentId: null,
      residualLikelihood: null,
      residualImpact: null,
      dueDate: null,
    },
    owner,
  )
  assert.deepEqual(
    updated.assets.map(link => link.assetId),
    [b.id],
  )
  assert.deepEqual(updated.incidents, [])
  assert.equal(updated.departmentId, null)
  assert.equal(updated.residualScore, null)
  assert.equal(await db.asset.count({ where: { id: { in: [a.id, b.id] } } }), 2)
  assert.equal(await db.incident.count({ where: { id: incident.id } }), 1)
})

test('risk PATCH validates merged residual pair, ACCEPT rationale and invalid references without writes', async () => {
  const risk = await createRisk()
  await assert.rejects(() => risks.updateRisk(risk.id, { residualLikelihood: null }, owner), bad)
  await risks.updateRisk(risk.id, { treatmentStrategy: 'ACCEPT' }, owner)
  await assert.rejects(() => risks.updateRisk(risk.id, { acceptanceRationale: null }, owner), bad)
  await assert.rejects(() => risks.updateRisk(risk.id, { assetIds: [randomUUID()] }, owner), bad)
  await assert.rejects(() => risks.updateRisk(risk.id, { incidentIds: [randomUUID()] }, owner), bad)
  assert.equal((await risks.getRisk(risk.id, owner)).acceptanceRationale, 'Within tolerance')
})

test('risk DELETE removes only pristine children and link rows, preserves source records and snapshots', async () => {
  implemented('deleteRisk')
  const asset = await createReadyAsset(fixtures, `A-${fixtures.suffix}`)
  const risk = await createRisk({ assetIds: [asset.id] })
  const control = await risks.addControl(risk.id, { title: 'UPS', status: 'PLANNED' }, owner)
  const action = await treatment(risk.id)
  await assert.rejects(() => risks.deleteRisk(risk.id, owner), ForbiddenException)
  assert.deepEqual(await risks.deleteRisk(risk.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.riskItem.count({ where: { id: risk.id } }), 0)
  assert.equal(await db.riskControl.count({ where: { id: control.id } }), 0)
  assert.equal(await db.riskTreatmentAction.count({ where: { id: action.id } }), 0)
  assert.equal(await db.asset.count({ where: { id: asset.id } }), 1)
  const log = await db.auditLog.findFirstOrThrow({ where: { action: 'RISK_DELETED', entityId: risk.id } })
  const old = log.oldValues as Record<string, unknown>
  assert.equal(old.riskNo, risk.riskNo)
  assert.equal((old.controls as unknown[]).length, 1)
  assert.equal((old.treatments as unknown[]).length, 1)
})

for (const state of [
  { status: 'IN_PROGRESS' },
  { progress: 10 },
  { outcome: 'Recorded' },
  { completedAt: new Date('2026-12-02') },
] as const) {
  test(`risk DELETE rejects action history ${Object.keys(state).join(',')}`, async () => {
    implemented('deleteRisk')
    const risk = await createRisk()
    const action = await treatment(risk.id)
    await db.riskTreatmentAction.update({ where: { id: action.id }, data: state })
    await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
    assert.equal(await db.riskTreatmentAction.count({ where: { id: action.id } }), 1)
  })
}

test('risk DELETE rejects review history even if risk has returned to an open state', async () => {
  implemented('deleteRisk')
  const risk = await createRisk()
  await db.riskReview.create({
    data: { riskId: risk.id, decision: 'CLOSE', note: 'Prior review', reviewedBy: fixtures.admin.id },
  })
  await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
})

test('control PATCH supports null clearing; DELETE requires Admin and retains child audit snapshot', async () => {
  implemented('updateControl')
  implemented('deleteControl')
  const risk = await createRisk()
  const control = await risks.addControl(
    risk.id,
    { title: 'UPS', controlCode: 'CTRL-1', framework: 'ISO', status: 'PLANNED', effectiveness: 10 },
    owner,
  )
  const changed = await risks.updateControl(
    control.id,
    { title: 'Tested UPS', controlCode: null, effectiveness: null, evidence: 'Test' },
    owner,
  )
  assert.equal(changed.controlCode, null)
  assert.equal(changed.effectiveness, null)
  await assert.rejects(() => risks.deleteControl(control.id, owner), ForbiddenException)
  assert.deepEqual(await risks.deleteControl(control.id, fixtures.adminActor), { deleted: true })
  assert.equal(await db.riskItem.count({ where: { id: risk.id } }), 1)
  const log = await db.auditLog.findFirstOrThrow({ where: { action: 'RISK_CONTROL_DELETED', entityId: risk.id } })
  assert.equal((log.oldValues as Record<string, unknown>).id, control.id)
})

test('treatment metadata PATCH preserves completion data and risk workflow, restricts assignee changes', async () => {
  const risk = await createRisk()
  const action = await treatment(risk.id)
  await risks.updateTreatment(action.id, { status: 'COMPLETED', outcome: 'UPS installed' }, owner)
  const before = await db.riskTreatmentAction.findUniqueOrThrow({ where: { id: action.id } })
  await assert.rejects(() => risks.updateTreatment(action.id, { title: 'Wrong user' }, other), ForbiddenException)
  await assert.rejects(() => risks.updateTreatment(action.id, { assigneeId: other.id }, owner), ForbiddenException)
  const updated = await risks.updateTreatment(
    action.id,
    { title: 'UPS complete', description: null, dueDate: '2026-12-15' },
    owner,
  )
  assert.equal(updated.title, 'UPS complete')
  assert.equal(updated.description, null)
  assert.equal(updated.progress, 100)
  assert.equal(updated.outcome, 'UPS installed')
  assert.equal(updated.completedAt?.toISOString(), before.completedAt?.toISOString())
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'MONITORING')
  const reassigned = await risks.updateTreatment(action.id, { assigneeId: other.id }, fixtures.adminActor)
  assert.equal(reassigned.assigneeId, other.id)
})

test('planned treatment metadata leaves risk TREATMENT_PLANNED and progress unchanged', async () => {
  const risk = await createRisk()
  const action = await treatment(risk.id)
  const updated = await risks.updateTreatment(action.id, { description: 'New plan' }, owner)
  assert.equal(updated.description, 'New plan')
  assert.equal(updated.status, 'PLANNED')
  assert.equal(updated.progress, 0)
  assert.equal(updated.outcome, null)
  assert.equal(updated.completedAt, null)
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'TREATMENT_PLANNED')
})

test('started treatment cannot be laundered into pristine PLANNED to bypass deletion', async () => {
  implemented('deleteTreatment')
  implemented('deleteRisk')
  const risk = await createRisk()
  const action = await treatment(risk.id)
  await risks.updateTreatment(action.id, { status: 'IN_PROGRESS', progress: 25, outcome: 'Work recorded' }, owner)
  await assert.rejects(
    () => risks.updateTreatment(action.id, { status: 'PLANNED', progress: 0, outcome: null }, owner),
    bad,
  )
  await assert.rejects(() => risks.deleteTreatment(action.id, fixtures.adminActor), bad)
  await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
})

test('treatment DELETE requires Admin, removes pristine action and synchronizes remaining active actions', async () => {
  implemented('deleteTreatment')
  const risk = await createRisk()
  const first = await treatment(risk.id)
  const second = await treatment(risk.id)
  await risks.updateTreatment(first.id, { status: 'IN_PROGRESS', progress: 20 }, owner)
  await assert.rejects(() => risks.deleteTreatment(second.id, owner), ForbiddenException)
  assert.deepEqual(await risks.deleteTreatment(second.id, fixtures.adminActor), { deleted: true })
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'TREATING')
  const third = await treatment(risk.id)
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'TREATING')
  await risks.updateTreatment(first.id, { status: 'CANCELLED' }, owner)
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'TREATMENT_PLANNED')
  await risks.deleteTreatment(third.id, fixtures.adminActor)
  assert.equal((await risks.getRisk(risk.id, owner)).status, 'MONITORING')
})

for (const status of ['IN_REVIEW', 'CLOSED', 'CANCELLED'] as const) {
  test(`${status} assessment blocks risk/child mutations and risk reviews uniformly`, async () => {
    const risk = await createRisk()
    const control = await risks.addControl(risk.id, { title: 'UPS', status: 'PLANNED' }, owner)
    const action = await treatment(risk.id)
    await db.riskAssessment.update({ where: { id: assessmentId }, data: { status } })
    for (const invoke of [
      () => createRisk(),
      () => risks.updateRisk(risk.id, { title: 'Late' }, owner),
      () => risks.addControl(risk.id, { title: 'Late', status: 'PLANNED' }, owner),
      () => risks.addTreatment(risk.id, { title: 'Late', assigneeId: owner.id, dueDate: '2026-12-12' }, owner),
      () => risks.updateTreatment(action.id, { progress: 10 }, owner),
      () => risks.reviewRisk(risk.id, { decision: 'CLOSE', note: 'Late review' }, fixtures.adminActor),
    ])
      await assert.rejects(invoke, bad)
    for (const name of ['updateControl', 'deleteControl', 'deleteTreatment', 'deleteRisk']) implemented(name)
    await assert.rejects(() => risks.updateControl(control.id, { title: 'Late' }, owner), bad)
    await assert.rejects(() => risks.deleteControl(control.id, fixtures.adminActor), bad)
    await assert.rejects(() => risks.deleteTreatment(action.id, fixtures.adminActor), bad)
    await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
  })
}

test('permissions follow actor, parent gate, review history and action pristine state in list/detail/children', async () => {
  const risk = await createRisk()
  await risks.addControl(risk.id, { title: 'UPS', status: 'PLANNED' }, owner)
  await treatment(risk.id)
  const adminView = await risks.getRisk(risk.id, fixtures.adminActor)
  assert.equal(adminView.permissions.canEdit, true)
  assert.equal(adminView.permissions.canDelete, true)
  assert.equal(adminView.controls[0].permissions.canDelete, true)
  assert.equal(adminView.treatments[0].permissions.canReassign, true)
  const otherView = await risks.getRisk(risk.id, other)
  assert.equal(otherView.permissions.canEdit, true)
  assert.equal(otherView.permissions.canDelete, false)
  assert.equal(otherView.treatments[0].permissions.canEdit, false)
  assert.equal(otherView.treatments[0].permissions.canReassign, false)
  const detail = await risks.getAssessment(assessmentId, owner)
  assert.equal(detail.permissions.canEdit, true)
  assert.equal(detail.permissions.canManageRisks, true)
  assert.equal(detail.permissions.canDelete, false)
  assert.equal((await risks.list(new ListRiskAssessmentsQuery(), owner)).data[0].permissions.canManageRisks, true)
  assert.equal((await risks.listRisks(new ListRisksQuery(), owner)).data[0].treatments[0].permissions.canEdit, true)
  await db.riskAssessment.update({ where: { id: assessmentId }, data: { status: 'IN_REVIEW' } })
  const locked = await risks.getAssessment(assessmentId, fixtures.adminActor)
  assert.equal(locked.permissions.canManageRisks, false)
  assert.equal(locked.risks[0].permissions.canEdit, false)
  assert.equal(locked.risks[0].controls[0].permissions.canDelete, false)
  assert.ok(locked.risks[0].permissions.editReason)
})

for (const next of ['deleted', 'IN_REVIEW'] as const) {
  test(`race: createRisk rechecks assessment after concurrent ${next}`, { timeout: 30000 }, async () => {
    const result = await raceAssessmentChange(
      async tx =>
        next === 'deleted'
          ? tx.riskAssessment.delete({ where: { id: assessmentId } })
          : tx.riskAssessment.update({ where: { id: assessmentId }, data: { status: next } }),
      service => service.createRisk(assessmentId, riskBody(), owner),
    )
    assert.ok(next === 'deleted' ? result.error instanceof NotFoundException : bad(result.error), String(result.error))
    assert.equal(await db.riskItem.count(), 0)
  })
}

for (const operation of ['updateControl', 'deleteControl', 'deleteTreatment', 'deleteRisk'] as const) {
  test(`race: ${operation} cannot mutate after risk finalizes under parent lock`, { timeout: 30000 }, async () => {
    implemented(operation)
    const risk = await createRisk()
    const control = await risks.addControl(risk.id, { title: 'UPS', status: 'PLANNED' }, owner)
    const action = await treatment(risk.id)
    const result = await raceAssessmentChange(
      async tx => {
        await tx.riskItem.update({ where: { id: risk.id }, data: { status: 'CLOSED' } })
      },
      service => {
        if (operation === 'updateControl') return service.updateControl(control.id, { title: 'Late' }, owner)
        if (operation === 'deleteControl') return service.deleteControl(control.id, fixtures.adminActor)
        if (operation === 'deleteTreatment') return service.deleteTreatment(action.id, fixtures.adminActor)
        return service.deleteRisk(risk.id, fixtures.adminActor)
      },
    )
    assert.ok(bad(result.error), String(result.error))
    assert.equal(await db.riskControl.count({ where: { id: control.id } }), 1)
    assert.equal(await db.riskTreatmentAction.count({ where: { id: action.id } }), 1)
  })
}

test('missing CRUD records return 404 without exposing Prisma errors', async () => {
  for (const name of [
    'updateAssessment',
    'deleteAssessment',
    'deleteRisk',
    'updateControl',
    'deleteControl',
    'deleteTreatment',
  ])
    implemented(name)
  for (const invoke of [
    () => risks.updateAssessment(randomUUID(), { title: 'Missing' }, owner),
    () => risks.deleteAssessment(randomUUID(), fixtures.adminActor),
    () => risks.deleteRisk(randomUUID(), fixtures.adminActor),
    () => risks.updateControl(randomUUID(), { title: 'Missing' }, owner),
    () => risks.deleteControl(randomUUID(), fixtures.adminActor),
    () => risks.deleteTreatment(randomUUID(), fixtures.adminActor),
  ])
    await assert.rejects(invoke, NotFoundException)
})

test('transformed PATCH keeps omitted assessment fields during merged validation', async () => {
  const patch = await pipe.transform(
    { title: 'Renamed assessment' },
    { type: 'body', metatype: UpdateRiskAssessmentDto },
  )
  const updated = await risks.updateAssessment(assessmentId, patch, owner)
  assert.equal(updated.title, 'Renamed assessment')
  assert.equal(updated.ownerId, owner.id)
  assert.equal(updated.approverId, fixtures.admin.id)
  assert.equal(updated.startDate.toISOString().slice(0, 10), '2026-12-01')
  assert.equal(updated.targetDate?.toISOString().slice(0, 10), '2026-12-20')
  const invalidDate = await pipe.transform(
    { startDate: '2026-12-25' },
    { type: 'body', metatype: UpdateRiskAssessmentDto },
  )
  await assert.rejects(() => risks.updateAssessment(assessmentId, invalidDate, owner), bad)
  const invalidOwner = await pipe.transform(
    { ownerId: fixtures.admin.id },
    { type: 'body', metatype: UpdateRiskAssessmentDto },
  )
  await assert.rejects(() => risks.updateAssessment(assessmentId, invalidOwner, owner), bad)
})

test('transformed PATCH keeps omitted risk scores, strategy and source links', async () => {
  const asset = await createReadyAsset(fixtures, `HTTP-${fixtures.suffix}`)
  const risk = await createRisk({ assetIds: [asset.id], source: 'AUDIT', treatmentStrategy: 'ACCEPT' })
  const patch = await pipe.transform({ title: 'Renamed risk' }, { type: 'body', metatype: UpdateRiskItemDto })
  const updated = await risks.updateRisk(risk.id, patch, owner)
  assert.equal(updated.title, 'Renamed risk')
  assert.equal(updated.likelihood, 3)
  assert.equal(updated.impact, 3)
  assert.equal(updated.residualScore, 1)
  assert.equal(updated.source, 'AUDIT')
  assert.equal(updated.treatmentStrategy, 'ACCEPT')
  assert.deepEqual(
    updated.assets.map(link => link.assetId),
    [asset.id],
  )
  const clearRationale = await pipe.transform(
    { acceptanceRationale: null },
    { type: 'body', metatype: UpdateRiskItemDto },
  )
  await assert.rejects(() => risks.updateRisk(risk.id, clearRationale, owner), bad)
})

test('legacy completion metadata PATCH does not invent a completion timestamp or sync the risk', async () => {
  const risk = await createRisk()
  const action = await treatment(risk.id)
  await db.riskTreatmentAction.update({
    where: { id: action.id },
    data: { status: 'COMPLETED', progress: 100, outcome: 'Recorded legacy result', completedAt: null },
  })
  const beforeRisk = await db.riskItem.findUniqueOrThrow({ where: { id: risk.id } })
  const patch = await pipe.transform(
    { title: 'Legacy action corrected' },
    { type: 'body', metatype: UpdateRiskTreatmentDto },
  )
  const updated = await risks.updateTreatment(action.id, patch, owner)
  assert.equal(updated.title, 'Legacy action corrected')
  assert.equal(updated.status, 'COMPLETED')
  assert.equal(updated.progress, 100)
  assert.equal(updated.outcome, 'Recorded legacy result')
  assert.equal(updated.completedAt, null)
  assert.equal((await risks.getRisk(risk.id, owner)).status, beforeRisk.status)
})

test('progress-only execution cannot be reset to zero to bypass parent or treatment deletion', async () => {
  const risk = await createRisk()
  const action = await treatment(risk.id)
  await risks.updateTreatment(action.id, { progress: 10 }, owner)
  await assert.rejects(() => risks.updateTreatment(action.id, { progress: 0 }, owner), bad)
  await assert.rejects(() => risks.deleteTreatment(action.id, fixtures.adminActor), bad)
  await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
})

test('approved assessment permits open risk work while assessment metadata and deletion stay locked', async () => {
  const risk = await createRisk()
  const action = await treatment(risk.id)
  await risks.reviewAssessment(assessmentId, { decision: 'SUBMIT', note: 'For approval' }, owner)
  await risks.reviewAssessment(
    assessmentId,
    { decision: 'APPROVE', note: 'Approved independently' },
    fixtures.adminActor,
  )
  const current = await risks.getAssessment(assessmentId, fixtures.adminActor)
  assert.equal(current.permissions.canEdit, false)
  assert.equal(current.permissions.canDelete, false)
  assert.equal(current.permissions.canManageRisks, true)
  await risks.updateRisk(risk.id, { title: 'Approved work' }, owner)
  const control = await risks.addControl(risk.id, { title: 'UPS', status: 'PLANNED' }, owner)
  await risks.updateControl(control.id, { title: 'Tested UPS' }, owner)
  await risks.updateTreatment(action.id, { status: 'IN_PROGRESS', progress: 10 }, owner)
  await createRisk()
  await assert.rejects(() => risks.updateAssessment(assessmentId, { title: 'Locked' }, owner), bad)
  await assert.rejects(() => risks.deleteRisk(risk.id, fixtures.adminActor), bad)
})

test('audit failure rolls back risk fields, link replacements and parent deletion', async () => {
  const asset = await createReadyAsset(fixtures, `ROLLBACK-${fixtures.suffix}`)
  const risk = await createRisk({ assetIds: [asset.id] })
  const client = db.$extends({
    query: {
      auditLog: {
        async create() {
          throw new Error('Audit storage unavailable')
        },
      },
    },
  })
  const failing = new RisksService(client as never)
  await assert.rejects(
    () => failing.updateRisk(risk.id, { title: 'Should roll back', assetIds: [] }, owner),
    /Audit storage unavailable/,
  )
  const unchanged = await risks.getRisk(risk.id, owner)
  assert.equal(unchanged.title, 'Risk')
  assert.deepEqual(
    unchanged.assets.map(link => link.assetId),
    [asset.id],
  )
  await assert.rejects(() => failing.deleteRisk(risk.id, fixtures.adminActor), /Audit storage unavailable/)
  assert.equal(await db.riskItem.count({ where: { id: risk.id } }), 1)
  assert.equal(await db.auditLog.count({ where: { entityId: risk.id } }), 1)
})
