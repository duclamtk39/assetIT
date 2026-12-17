import 'reflect-metadata'
import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ValidationPipe } from '@nestjs/common'
import {
  CreateRiskItemDto,
  CreateRiskTreatmentDto,
  UpdateRiskItemDto,
  UpdateRiskTreatmentDto,
} from '../src/modules/risks/risks.dto'
import { RisksService } from '../src/modules/risks/risks.service'

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const actor = { id: 'f2c3104d-f968-4fd3-91d7-e26889277c79', role: 'IT', departmentId: null }
const assessmentId = '543f90f8-c69a-4ccd-9a90-7c9f13d903dc'
const riskId = 'f5ea32f5-548b-4e33-9286-182d39519f50'
const treatmentId = 'da2087e4-5b2d-4d27-ad7e-86282e18f7ef'
const invalidIsoDates = ['2026-W49-5', '2026-338']

// This boundary double keeps the parser regression database-free while exercising the real
// ValidationPipe and service methods. Persistence methods accept data so tests can assert that
// malformed dates are rejected before any write reaches Prisma.
function fixture() {
  let riskRecord = {
    id: riskId,
    assessmentId,
    riskNo: 'RR-2026-TEST0001',
    title: 'Risk',
    category: 'Operations',
    scenario: 'Service interruption',
    threat: 'Power loss',
    vulnerability: 'No redundant power',
    existingControls: null,
    source: 'MANUAL',
    status: 'ASSESSED',
    likelihood: 3,
    impact: 3,
    inherentScore: 9,
    inherentLevel: 'MEDIUM',
    residualLikelihood: 2,
    residualImpact: 2,
    residualScore: 4,
    residualLevel: 'LOW',
    treatmentStrategy: 'MITIGATE',
    acceptanceRationale: null,
    ownerId: actor.id,
    departmentId: null,
    dueDate: new Date('2028-01-01'),
    nextReviewAt: new Date('2028-06-01'),
    createdBy: actor.id,
    assessment: { status: 'APPROVED' },
    controls: [],
    treatments: [],
    reviews: [],
    assets: [],
    incidents: [],
    owner: null,
    department: null,
  }
  let actionRecord = {
    id: treatmentId,
    riskId,
    title: 'Mitigate risk',
    description: null,
    assigneeId: actor.id,
    dueDate: new Date('2028-01-01'),
    status: 'PLANNED',
    progress: 0,
    outcome: null,
    completedAt: null,
  }
  let writes = 0
  let lastRiskData: Record<string, unknown> | undefined
  let lastTreatmentData: Record<string, unknown> | undefined
  const assessment = { id: assessmentId, status: 'APPROVED', _count: { risks: 0, reviews: 0 } }
  const tx = {
    $queryRaw: async () => [],
    riskAssessment: { findUnique: async () => structuredClone(assessment) },
    user: { findFirst: async () => ({ id: actor.id }) },
    riskItem: {
      findUnique: async (args: { select?: Record<string, unknown> }) =>
        args.select ? { assessmentId } : structuredClone(riskRecord),
      findUniqueOrThrow: async () => structuredClone(riskRecord),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        lastRiskData = data
        riskRecord = { ...riskRecord, ...data }
        return structuredClone(riskRecord)
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        lastRiskData = data
        riskRecord = {
          ...riskRecord,
          ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
        }
        return structuredClone(riskRecord)
      },
    },
    riskTreatmentAction: {
      findUnique: async (args: { select?: Record<string, unknown> }) =>
        args.select ? { riskId } : structuredClone(actionRecord),
      create: async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        lastTreatmentData = data
        actionRecord = { ...actionRecord, ...data }
        return structuredClone(actionRecord)
      },
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        lastTreatmentData = data
        actionRecord = {
          ...actionRecord,
          ...Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)),
        }
        return structuredClone(actionRecord)
      },
      findMany: async () => [structuredClone(actionRecord)],
    },
    auditLog: { create: async () => ({}) },
  }
  const db = { ...tx, $transaction: async <T>(callback: (transaction: typeof tx) => Promise<T>) => callback(tx) }
  return {
    service: new RisksService(db as never),
    writes: () => writes,
    lastRiskData: () => lastRiskData,
    lastTreatmentData: () => lastTreatmentData,
  }
}

function assertBadRequest(error: unknown) {
  assert.ok(error instanceof BadRequestException)
  assert.equal(error.getStatus(), 400)
  return true
}

for (const value of invalidIsoDates) {
  test(`risk PATCH rejects ISO date accepted by DTO but not parsed by Date: ${value}`, async () => {
    const { service, writes } = fixture()
    const body = await pipe.transform({ dueDate: value }, { type: 'body', metatype: UpdateRiskItemDto })
    assert.equal(body.dueDate, value)
    assert.equal(body.nextReviewAt, undefined)
    assert.equal(Number.isFinite(new Date(value).getTime()), false)
    await assert.rejects(service.updateRisk(riskId, body, actor), assertBadRequest)
    assert.equal(writes(), 0)
  })

  test(`risk PATCH rejects invalid nextReviewAt before persistence: ${value}`, async () => {
    const { service, writes } = fixture()
    const body = await pipe.transform({ nextReviewAt: value }, { type: 'body', metatype: UpdateRiskItemDto })
    assert.equal(body.nextReviewAt, value)
    assert.equal(Number.isFinite(new Date(value).getTime()), false)
    await assert.rejects(service.updateRisk(riskId, body, actor), assertBadRequest)
    assert.equal(writes(), 0)
  })

  test(`treatment PATCH rejects ISO dueDate accepted by DTO but not parsed by Date: ${value}`, async () => {
    const { service, writes } = fixture()
    const body = await pipe.transform({ dueDate: value }, { type: 'body', metatype: UpdateRiskTreatmentDto })
    assert.equal(body.dueDate, value)
    assert.equal(Number.isFinite(new Date(value).getTime()), false)
    await assert.rejects(service.updateTreatment(treatmentId, body, actor), assertBadRequest)
    assert.equal(writes(), 0)
  })

  test(`treatment creation rejects invalid required dueDate before persistence: ${value}`, async () => {
    const { service, writes } = fixture()
    const body = await pipe.transform(
      { title: 'Mitigate risk', assigneeId: actor.id, dueDate: value },
      { type: 'body', metatype: CreateRiskTreatmentDto },
    )
    assert.equal(body.dueDate, value)
    assert.equal(Number.isFinite(new Date(value).getTime()), false)
    await assert.rejects(service.addTreatment(riskId, body, actor), assertBadRequest)
    assert.equal(writes(), 0)
  })

  for (const field of ['dueDate', 'nextReviewAt'] as const) {
    test(`risk creation rejects invalid ${field} before persistence: ${value}`, async () => {
      const { service, writes } = fixture()
      const body = await pipe.transform(
        {
          title: 'Risk',
          category: 'Operations',
          scenario: 'Service interruption',
          threat: 'Power loss',
          vulnerability: 'No redundant power',
          ownerId: actor.id,
          likelihood: 3,
          impact: 3,
          [field]: value,
        },
        { type: 'body', metatype: CreateRiskItemDto },
      )
      assert.equal(body[field], value)
      await assert.rejects(service.createRisk(assessmentId, body, actor), assertBadRequest)
      assert.equal(writes(), 0)
    })
  }
}

test('valid required treatment dates persist as Date values', async () => {
  const createdFixture = fixture()
  const createBody = await pipe.transform(
    { title: 'Mitigate risk', assigneeId: actor.id, dueDate: '2028-02-29' },
    { type: 'body', metatype: CreateRiskTreatmentDto },
  )
  await createdFixture.service.addTreatment(riskId, createBody, actor)
  assert.ok(createdFixture.lastTreatmentData()?.dueDate instanceof Date)
  assert.equal((createdFixture.lastTreatmentData()?.dueDate as Date).toISOString(), '2028-02-29T00:00:00.000Z')

  const updateFixture = fixture()
  const updateBody = await pipe.transform({ dueDate: '2028-02-29' }, { type: 'body', metatype: UpdateRiskTreatmentDto })
  await updateFixture.service.updateTreatment(treatmentId, updateBody, actor)
  assert.ok(updateFixture.lastTreatmentData()?.dueDate instanceof Date)
  assert.equal((updateFixture.lastTreatmentData()?.dueDate as Date).toISOString(), '2028-02-29T00:00:00.000Z')
})

test('risk optional dates preserve omitted and nullable clear behavior', async () => {
  const omittedFixture = fixture()
  const omittedBody = await pipe.transform({ title: 'Updated risk' }, { type: 'body', metatype: UpdateRiskItemDto })
  const omitted = await omittedFixture.service.updateRisk(riskId, omittedBody, actor)
  assert.equal(omittedFixture.lastRiskData()?.dueDate, undefined)
  assert.equal(omittedFixture.lastRiskData()?.nextReviewAt, undefined)
  assert.deepEqual(omitted.dueDate, new Date('2028-01-01'))
  assert.deepEqual(omitted.nextReviewAt, new Date('2028-06-01'))

  const clearFixture = fixture()
  const clearBody = await pipe.transform(
    { dueDate: null, nextReviewAt: null },
    { type: 'body', metatype: UpdateRiskItemDto },
  )
  const cleared = await clearFixture.service.updateRisk(riskId, clearBody, actor)
  assert.equal(clearFixture.lastRiskData()?.dueDate, null)
  assert.equal(clearFixture.lastRiskData()?.nextReviewAt, null)
  assert.equal(cleared.dueDate, null)
  assert.equal(cleared.nextReviewAt, null)
})

for (const field of ['dueDate', 'nextReviewAt'] as const) {
  test(`risk PATCH preserves valid leap-day ${field}`, async () => {
    const { service } = fixture()
    const body = await pipe.transform({ [field]: '2028-02-29' }, { type: 'body', metatype: UpdateRiskItemDto })
    const updated = await service.updateRisk(riskId, body, actor)
    assert.ok(updated[field] instanceof Date)
    assert.equal(updated[field].toISOString(), '2028-02-29T00:00:00.000Z')
  })
}

test('treatment metadata PATCH preserves omitted dueDate and workflow', async () => {
  const { service, lastTreatmentData } = fixture()
  const body = await pipe.transform({ title: 'Updated treatment' }, { type: 'body', metatype: UpdateRiskTreatmentDto })
  const updated = await service.updateTreatment(treatmentId, body, actor)
  assert.equal(lastTreatmentData()?.dueDate, undefined)
  assert.deepEqual(updated.dueDate, new Date('2028-01-01'))
  assert.equal(updated.status, 'PLANNED')
  assert.equal(updated.progress, 0)
  assert.equal(updated.outcome, null)
  assert.equal(updated.completedAt, null)
})
