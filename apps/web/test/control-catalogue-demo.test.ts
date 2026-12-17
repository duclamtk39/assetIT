import assert from 'node:assert/strict'
import test from 'node:test'
import { createHash } from 'node:crypto'
import { annexControls } from '../../api/src/modules/compliance/annex-a'
import { ApiError } from '../src/services/api-client'
import { createComplianceDemo } from '../src/features/compliance/compliance-demo'
import { createRiskDemoStore, riskDemoStore } from '../src/features/risks/risk-demo-store'
import { demoAssessment, demoRisks } from '../src/features/risks/risk-demo-fixtures'
import type {
  Catalogue,
  ControlDetail,
  ComplianceDocument,
  ComplianceSummary,
  SoaDetail,
} from '../src/features/compliance/types'

const hash = () => createHash('sha256').update(JSON.stringify(annexControls)).digest('hex')
const input = (code = 'CUSTOM.1') => ({
  code,
  theme: 'PEOPLE',
  title: 'Custom control',
  titleVi: 'Kiểm soát tùy chỉnh',
})
const status = (expected: number) => (error: unknown) => error instanceof ApiError && error.status === expected
const detail = (demo: ReturnType<typeof createComplianceDemo>, id: string) =>
  demo.get<ControlDetail>(`/compliance/controls/${id}`)
const update = (demo: ReturnType<typeof createComplianceDemo>, item: ControlDetail, patch: object) =>
  demo.patch<ControlDetail>(`/compliance/controls/${item.id}`, { expectedRevision: item.revision, ...patch })
const remove = (demo: ReturnType<typeof createComplianceDemo>, item: ControlDetail) =>
  demo.delete(`/compliance/controls/${item.id}?expectedRevision=${item.revision}`)
const create = (demo: ReturnType<typeof createComplianceDemo>, code?: string) =>
  demo.post<ControlDetail>('/compliance/controls', input(code))

test('demo catalogue CRUD is detached, dynamic beyond100, ordered, revisioned and uses new UUID on reuse', async () => {
  const initialHash = hash()
  const demo = createComplianceDemo()
  const separate = createComplianceDemo()
  const seed = await demo.get<Catalogue>('/compliance/controls')
  assert.equal(seed.controls.length, 93)
  assert.equal(seed.permissions?.canCreate, true)
  for (let i = 0; i < 8; i++) await create(demo, `X.${i}`)
  const catalogue = await demo.get<Catalogue>('/compliance/controls')
  assert.equal(catalogue.controls.length, 101)
  assert.equal((await separate.get<Catalogue>('/compliance/controls')).controls.length, 93)
  const first = catalogue.controls.find(item => item.code === 'X.0')!
  assert.match(first.id, /^[0-9a-f-]{36}$/i)
  assert.equal(first.revision, 1)
  const before = await detail(demo, first.id)
  assert.equal((await update(demo, before, { title: before.title, titleVi: undefined })).revision, 1)
  const changed = await update(demo, before, { titleVi: ' Tên mới ', theme: 'TECHNOLOGICAL' })
  assert.equal(changed.revision, 2)
  assert.equal(changed.titleVi, 'Tên mới')
  const afterMove = await demo.get<Catalogue>('/compliance/controls')
  assert.equal(afterMove.controls.filter(item => item.theme === 'TECHNOLOGICAL').at(-1)?.id, changed.id)
  await assert.rejects(update(demo, before, { title: 'Stale' }), status(409))
  await assert.rejects(remove(demo, before), status(409))
  await remove(demo, changed)
  await assert.rejects(detail(demo, first.id), status(404))
  const reused = await create(demo, first.code)
  assert.notEqual(reused.id, first.id)
  assert.equal(reused.revision, 1)
  reused.title = 'Local mutation'
  assert.notEqual((await detail(demo, reused.id)).title, reused.title)
  assert.equal((await demo.get<ComplianceSummary>('/compliance/summary')).totalControls, 101)
  assert.equal(hash(), initialHash)
})

test('demo catalogue validates before mutation including code immutability and required revision', async () => {
  const demo = createComplianceDemo()
  const item = await create(demo, ' custom.1 ')
  assert.equal(item.code, 'CUSTOM.1')
  for (const code of ['ß', 'ı', 'MÃ', 'X'.repeat(81), '', 'X Y']) await assert.rejects(create(demo, code), status(400))
  await assert.rejects(create(demo, 'custom.1'), status(409))
  for (const patch of [
    { code: 'NEW' },
    { title: null },
    { title: ' ' },
    { titleVi: null },
    { theme: 'OTHER' },
    { title: '😀'.repeat(251) },
    { unexpected: true },
  ])
    await assert.rejects(update(demo, item, patch), status(400))
  for (const expectedRevision of [undefined, null, 0, 1.5, '1'])
    await assert.rejects(demo.patch(`/compliance/controls/${item.id}`, { title: 'New', expectedRevision }), status(400))
  await assert.rejects(demo.delete(`/compliance/controls/${item.id}`), status(400))
  await assert.rejects(demo.get('/compliance/controls/not-a-uuid'), status(400))
  assert.deepEqual(await detail(demo, item.id), item)
})

for (const field of ['title', 'titleVi'] as const) {
  test(`demo catalogue rejects NUL in ${field} without creating or updating a control`, async () => {
    const demo = createComplianceDemo()
    const item = await create(demo)
    const before = await demo.get<Catalogue>('/compliance/controls')
    const invalidTitle = { [field]: 'Tên\u0000không hợp lệ' }
    await assert.rejects(demo.post('/compliance/controls', { ...input('INVALID-NUL'), ...invalidTitle }), status(400))
    assert.deepEqual(await demo.get<Catalogue>('/compliance/controls'), before)
    await assert.rejects(update(demo, item, invalidTitle), status(400))
    assert.deepEqual(await detail(demo, item.id), item)
    assert.deepEqual(await demo.get<Catalogue>('/compliance/controls'), before)
  })
}

test('demo actor changes permissions and endpoint authorization without resetting data or fetching', async () => {
  const original = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw new Error('Demo không được gọi fetch')
  }
  try {
    const demo = createComplianceDemo()
    const item = await create(demo)
    demo.setActor({ admin: false, complianceAccess: true })
    assert.equal((await detail(demo, item.id)).permissions.canEdit, false)
    assert.equal((await demo.get<Catalogue>('/compliance/controls')).permissions?.canCreate, false)
    await assert.rejects(create(demo, 'DENIED'), status(403))
    await assert.rejects(update(demo, item, { title: 'Denied' }), status(403))
    await assert.rejects(remove(demo, item), status(403))
    const soa = await demo.post<SoaDetail>('/compliance/soa', { version: 'ISO', scope: 'Allowed ISO write' })
    assert.equal(soa.permissions?.canEdit, true)
    demo.setActor({ admin: false, complianceAccess: false })
    for (const path of [
      '/compliance/controls',
      `/compliance/controls/${item.id}`,
      '/compliance/soa',
      '/compliance/documents',
      '/compliance/summary',
    ])
      await assert.rejects(demo.get(path), status(403))
    await assert.rejects(demo.patch(`/compliance/soa/${soa.id}`, { scope: 'Denied' }), status(403))
    await assert.rejects(demo.upload(`/compliance/documents/demo/files`, new File(['x'], 'x.txt')), status(403))
    demo.setActor({ admin: true, complianceAccess: false })
    assert.equal((await detail(demo, item.id)).title, item.title)
    assert.equal((await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)).scope, 'Allowed ISO write')
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = original
  }
})

test('demo risk references are exact, include seeded risk before visiting screen and update from whole store', async () => {
  const seeded = createComplianceDemo({ getRiskReferenceCount: code => riskDemoStore.countControlReferences(code) })
  const a814 = (await seeded.get<Catalogue>('/compliance/controls')).controls.find(item => item.code === 'A.8.14')!
  assert.equal(a814.references.riskControls, 1)
  assert.equal(a814.permissions.canDelete, false)
  await assert.rejects(remove(seeded, a814), status(409))
  const risks = createRiskDemoStore({ risks: demoRisks, assessments: [demoAssessment] })
  const demo = createComplianceDemo({ getRiskReferenceCount: code => risks.countControlReferences(code) })
  const item = await create(demo)
  const state = risks.getState()
  state.risks[0].status = 'CLOSED'
  state.risks[0].controls.push({ ...state.risks[0].controls[0], id: 'custom', controlCode: item.code })
  risks.setState(state)
  assert.equal((await detail(demo, item.id)).references.riskControls, 1)
  await assert.rejects(remove(demo, item), status(409))
  state.risks[0].controls.find(control => control.id === 'custom')!.controlCode = 'custom.1'
  risks.setState(state)
  assert.equal((await detail(demo, item.id)).references.total, 0)
  await remove(demo, item)
})

test('demo SoA draft and clone use current catalogue; issue snapshots metadata, themes and denominator', async () => {
  const demo = createComplianceDemo()
  const item = await create(demo)
  const soa = await demo.post<SoaDetail>('/compliance/soa', { version: 'DYNAMIC', scope: 'Live scope' })
  await remove(demo, item)
  const replacement = await create(demo, 'AFTER-DRAFT')
  const live = await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)
  assert.equal(
    live.entries.some(control => control.code === item.code),
    false,
  )
  assert.equal(
    live.entries.some(control => control.code === replacement.code),
    true,
  )
  await assert.rejects(demo.post(`/compliance/soa/${soa.id}/issue`), /94/)
  for (const control of live.entries)
    await demo.patch(`/compliance/soa/${soa.id}/entries/${control.code}`, {
      decision: 'APPLICABLE',
      justification: 'Áp dụng',
    })
  const issued = await demo.post<SoaDetail>(`/compliance/soa/${soa.id}/issue`)
  assert.equal(issued.catalogueSnapshot?.controls.length, 94)
  assert.deepEqual(issued.themes, issued.catalogueSnapshot?.themes)
  await update(demo, replacement, { title: 'Changed live', theme: 'PHYSICAL' })
  await create(demo, 'AFTER-ISSUE')
  const historical = await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)
  assert.deepEqual(historical.entries, issued.entries)
  assert.deepEqual(historical.catalogueSnapshot, issued.catalogueSnapshot)
  const cloned = await demo.post<SoaDetail>('/compliance/soa', {
    version: 'CLONE',
    scope: 'Current metadata',
    cloneFromId: soa.id,
  })
  assert.equal(cloned.entries.length, 95)
  assert.equal(cloned.entries.find(control => control.code === replacement.code)?.title, 'Changed live')
  assert.equal(cloned.entries.find(control => control.code === 'AFTER-ISSUE')?.entry, null)
  assert.equal(cloned.entries.filter(control => control.entry).length, 94)
  assert.equal((await demo.get<ComplianceSummary>('/compliance/summary')).soa?.totalControls, 94)
  await assert.rejects(remove(demo, await detail(demo, replacement.id)), status(409))
})

test('demo captures document subsets on every exit from draft and filters by custom code', async () => {
  const demo = createComplianceDemo()
  const item = await create(demo)
  const make = (documentCode: string, extra = {}) =>
    demo.post<ComplianceDocument>('/compliance/documents', {
      documentCode,
      title: 'Tài liệu',
      version: '1.0',
      ownerId: 'owner',
      controlCodes: [item.code],
      ...extra,
    })
  const first = await make('DRAFT-WITHDRAW')
  const withdrawn = await demo.post<ComplianceDocument>(`/compliance/documents/${first.id}/withdraw`)
  assert.equal(withdrawn.status, 'WITHDRAWN')
  assert.deepEqual(
    withdrawn.controlMetadata?.map(control => control.code),
    [item.code],
  )
  assert.equal(withdrawn.catalogueSnapshot?.controls.length, 1)
  const previous = await make('PREVIOUS-DRAFT')
  const next = await make('NEXT', { supersedesId: previous.id })
  await demo.upload(`/compliance/documents/${next.id}/files`, new File(['data'], 'evidence.txt'))
  const issued = await demo.post<ComplianceDocument>(`/compliance/documents/${next.id}/issue`)
  const superseded = await demo.get<ComplianceDocument>(`/compliance/documents/${previous.id}`)
  assert.equal(superseded.status, 'SUPERSEDED')
  assert.deepEqual(superseded.catalogueSnapshot?.controls, issued.catalogueSnapshot?.controls)
  await update(demo, item, { titleVi: 'Tên mới' })
  assert.deepEqual(
    (await demo.get<ComplianceDocument>(`/compliance/documents/${first.id}`)).controlMetadata,
    withdrawn.controlMetadata,
  )
  const filtered = await demo.get<{ data: ComplianceDocument[]; total: number }>(
    `/compliance/documents?controlCode=${item.code}`,
  )
  assert.equal(filtered.total, 3)
  assert.equal((await detail(demo, item.id)).references.documents, 3)
  await assert.rejects(remove(demo, await detail(demo, item.id)), status(409))
  await assert.rejects(make('TOO-MANY', { controlCodes: Array(1001).fill(item.code) }), status(400))
  const empty = await make('NO-LINKS', { controlCodes: [] })
  const emptyWithdrawn = await demo.post<ComplianceDocument>(`/compliance/documents/${empty.id}/withdraw`)
  assert.deepEqual(emptyWithdrawn.catalogueSnapshot?.controls, [])
})
