import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ValidationPipe } from '@nestjs/common'
import * as RiskDtos from '../src/modules/risks/risks.dto'
import {
  CreateRiskAssessmentDto,
  CreateRiskControlDto,
  CreateRiskItemDto,
  CreateRiskTreatmentDto,
  ReviewRiskDto,
  UpdateRiskItemDto,
  UpdateRiskTreatmentDto,
} from '../src/modules/risks/risks.dto'

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const ownerId = 'b1d846be-3012-47c9-9e91-0123456789ab'
const assessmentBody = { title: 'Assessment', scope: 'IT systems', ownerId, startDate: '2026-12-01' }
const riskBody = {
  title: 'Risk',
  category: 'Operations',
  scenario: 'Service interruption',
  threat: 'Power loss',
  vulnerability: 'No redundant power',
  ownerId,
  likelihood: 3,
  impact: 3,
}

async function rejectsBadRequest(metatype: new () => object, body: object, field: string) {
  await assert.rejects(
    () => pipe.transform(body, { type: 'body', metatype }),
    error => {
      assert.ok(error instanceof BadRequestException)
      assert.equal(error.getStatus(), 400)
      const response = error.getResponse() as { message: string[] }
      assert.ok(
        response.message.some(message => message.includes(field)),
        JSON.stringify(response),
      )
      return true
    },
  )
}

test('risk DTOs keep omitted methodology and link arrays at their supported defaults', async () => {
  const assessment = await pipe.transform(assessmentBody, { type: 'body', metatype: CreateRiskAssessmentDto })
  assert.equal(assessment.methodology, 'ISO_27005_NIST_800_30')
  const risk = await pipe.transform(riskBody, { type: 'body', metatype: CreateRiskItemDto })
  assert.deepEqual(risk.assetIds, [])
  assert.deepEqual(risk.incidentIds, [])
  assert.equal(risk.source, 'MANUAL')
  assert.equal(risk.treatmentStrategy, 'MITIGATE')
  const control = await pipe.transform({ title: 'UPS' }, { type: 'body', metatype: CreateRiskControlDto })
  assert.equal(control.status, 'PLANNED')
})

test('risk update status rejects explicit null', async () => {
  await rejectsBadRequest(UpdateRiskItemDto, { status: null }, 'status')
})

for (const field of ['source', 'treatmentStrategy']) {
  test(`new risk ${field} rejects explicit null`, async () => {
    await rejectsBadRequest(CreateRiskItemDto, { ...riskBody, [field]: null }, field)
  })
}

test('control status rejects explicit null', async () => {
  await rejectsBadRequest(CreateRiskControlDto, { title: 'UPS', status: null }, 'status')
})

test('assessment methodology rejects explicit null instead of passing it to trim', async () => {
  await rejectsBadRequest(CreateRiskAssessmentDto, { ...assessmentBody, methodology: null }, 'methodology')
})

for (const field of ['assetIds', 'incidentIds']) {
  test(`risk ${field} rejects explicit null instead of passing it to length`, async () => {
    await rejectsBadRequest(CreateRiskItemDto, { ...riskBody, [field]: null }, field)
  })
}

for (const field of ['title', 'scope', 'methodology']) {
  test(`assessment ${field} rejects whitespace-only text`, async () => {
    await rejectsBadRequest(CreateRiskAssessmentDto, { ...assessmentBody, [field]: ' \t\n ' }, field)
  })
}

for (const field of ['title', 'category', 'scenario', 'threat', 'vulnerability']) {
  test(`new risk ${field} rejects whitespace-only text`, async () => {
    await rejectsBadRequest(CreateRiskItemDto, { ...riskBody, [field]: ' \t\n ' }, field)
  })
  test(`risk update cannot replace required ${field} with whitespace-only text`, async () => {
    await rejectsBadRequest(UpdateRiskItemDto, { [field]: ' \t\n ' }, field)
  })
}

test('control title rejects whitespace-only text', async () => {
  await rejectsBadRequest(CreateRiskControlDto, { title: ' \t\n ' }, 'title')
})

test('treatment title rejects whitespace-only text', async () => {
  await rejectsBadRequest(
    CreateRiskTreatmentDto,
    { title: ' \t\n ', assigneeId: ownerId, dueDate: '2026-12-10' },
    'title',
  )
})

test('review note rejects whitespace-only text', async () => {
  await rejectsBadRequest(ReviewRiskDto, { decision: 'CLOSE', note: ' \t\n ' }, 'note')
})

for (const field of [
  'title',
  'category',
  'scenario',
  'threat',
  'vulnerability',
  'ownerId',
  'likelihood',
  'impact',
  'treatmentStrategy',
]) {
  test(`risk PATCH rejects null for required ${field}`, async () => {
    await rejectsBadRequest(UpdateRiskItemDto, { [field]: null }, field)
  })
}

for (const field of ['assetIds', 'incidentIds']) {
  test(`risk PATCH ${field} has no default, accepts clear and rejects null`, async () => {
    const omitted = await pipe.transform({ title: 'Changed' }, { type: 'body', metatype: UpdateRiskItemDto })
    assert.equal(omitted[field], undefined)
    const cleared = await pipe.transform({ [field]: [] }, { type: 'body', metatype: UpdateRiskItemDto })
    assert.deepEqual(cleared[field], [])
    await rejectsBadRequest(UpdateRiskItemDto, { [field]: null }, field)
  })
}

for (const [name, required] of [
  ['UpdateRiskAssessmentDto', ['title', 'scope', 'methodology', 'ownerId', 'startDate']],
  ['UpdateRiskControlDto', ['title', 'status']],
  ['UpdateRiskTreatmentDto', ['title', 'assigneeId', 'dueDate', 'status', 'progress']],
] as const) {
  test(`${name} exists and rejects required null fields`, async () => {
    const dto = (RiskDtos as unknown as Record<string, new () => object>)[name]
    assert.equal(typeof dto, 'function', `${name} must be provided for the PATCH route`)
    for (const field of required) await rejectsBadRequest(dto, { [field]: null }, field)
    await rejectsBadRequest(dto, { title: ' \t\n ' }, 'title')
  })
}

test('risk and treatment PATCH accept nullable optional clears and treatment metadata', async () => {
  const risk = await pipe.transform(
    { departmentId: null, dueDate: null, residualLikelihood: null, residualImpact: null, acceptanceRationale: null },
    { type: 'body', metatype: UpdateRiskItemDto },
  )
  assert.equal(risk.departmentId, null)
  assert.equal(risk.residualLikelihood, null)
  const treatment = await pipe.transform(
    { title: 'Changed', description: null, assigneeId: ownerId, dueDate: '2026-12-10', outcome: null },
    { type: 'body', metatype: UpdateRiskTreatmentDto },
  )
  assert.equal(treatment.description, null)
  assert.equal(treatment.title, 'Changed')
})
