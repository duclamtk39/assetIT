import assert from 'node:assert/strict'
import test from 'node:test'
import {
  documentForm,
  documentPayload,
  evidenceSourceForm,
  evidenceSourcePayload,
} from '../src/features/compliance/compliance-form'
import { createComplianceDemo } from '../src/features/compliance/compliance-demo'
import type { Catalogue, ComplianceDocument, ControlDetail } from '../src/features/compliance/types'

const controlId = 'b5759abf-f750-4a9d-ad5d-d4213ca60d04'
const documentId = 'f7633aa5-4747-4669-873e-279338288227'

test('URL tài liệu giữ UUID, chế độ và kiểm soát quay lại, từ chối tham số sai', async () => {
  const links = await import('../src/features/compliance/evidence-links')
  for (const mode of ['view', 'edit'] as const) {
    const url = links.documentRoute(documentId, mode, controlId)
    assert.deepEqual(links.parseDocumentLink(new URL(url, 'https://qa.test').search), {
      documentId,
      mode,
      controlId,
    })
  }
  assert.deepEqual(links.parseDocumentLink('?mode=create&control=' + controlId), { mode: 'create', controlId })
  assert.equal(links.parseControlLink('?control=' + controlId), controlId)
  assert.equal(links.parseDocumentLink(''), null)
  for (const query of [
    '?document=wrong&mode=view',
    '?document=' + documentId + '&mode=delete',
    '?document=' + documentId + '&mode=create',
    '?mode=edit',
    '?mode=create&control=wrong',
    '?mode=create&mode=view',
  ])
    assert.throws(() => links.parseDocumentLink(query))
  assert.throws(() => links.parseControlLink('?control=wrong'))
})

test('form kiểm soát giữ và PATCH nguồn theo revision hiện tại', () => {
  const record = {
    id: controlId,
    code: 'A.5.1',
    theme: 'ORGANIZATIONAL',
    title: 'Controls',
    titleVi: 'Kiểm soát',
    sortOrder: 1,
    revision: 8,
    references: { soaEntries: 0, soaSnapshots: 0, documents: 0, riskControls: 0, total: 0 },
    permissions: { canEdit: true, canDelete: true },
    evidenceSource: { moduleKey: 'assets', module: 'Sổ tài sản', route: '/assets', description: 'Nơi tra cứu' },
  } as ControlDetail
  const form = evidenceSourceForm(record.evidenceSource)
  assert.equal(form.moduleKey, 'assets')
  assert.equal(form.description, 'Nơi tra cứu')
  assert.deepEqual(evidenceSourcePayload({ ...form, moduleKey: 'audit' }, record.revision), {
    expectedRevision: 8,
    evidenceSource: { moduleKey: 'audit', description: 'Nơi tra cứu' },
  })
  assert.equal(evidenceSourcePayload({ ...form, moduleKey: '' }, record.revision).evidenceSource, null)
})

test('form giữ token lúc mở form và bỏ liên kết khi chỉ đổi metadata', () => {
  const record = {
    id: documentId,
    documentCode: 'QA',
    title: 'Hồ sơ',
    type: 'RECORD',
    status: 'DRAFT',
    version: '1',
    summary: null,
    issuedAt: null,
    effectiveFrom: null,
    nextReviewAt: null,
    approvedAt: null,
    owner: { id: 'owner' },
    controls: [{ controlCode: 'A.5.1' }],
    files: [],
    controlLinksRevision: 7,
  } as ComplianceDocument
  const form = documentForm(record)
  const metadata = documentPayload({ ...form, title: 'Đổi tên' }, true, record)
  assert.equal(Object.hasOwn(metadata, 'controlCodes'), false)
  assert.equal(Object.hasOwn(metadata, 'expectedControlLinksRevision'), false)
  const links = documentPayload({ ...form, controlCodes: ['A.5.2'] }, true, record)
  assert.deepEqual(links.controlCodes, ['A.5.2'])
  assert.equal(links.expectedControlLinksRevision, 7)
  assert.throws(() => documentPayload({ ...form, controlCodes: [] }, true))
})

test('demo lưu nguồn, giữ null và chỉ Admin được sửa nguồn', async () => {
  const demo = createComplianceDemo()
  const cat = await demo.get<Catalogue>('/compliance/controls')
  const target = cat.controls.find(row => row.code === 'A.5.13')!
  const saved = await demo.patch<ControlDetail>('/compliance/controls/' + target.id, {
    expectedRevision: target.revision,
    evidenceSource: { moduleKey: 'assets', description: ' Nơi tra cứu ' },
  })
  assert.equal(saved.evidenceSource?.moduleKey, 'assets')
  assert.equal(saved.evidenceSource?.description, 'Nơi tra cứu')
  assert.equal(saved.revision, target.revision + 1)
  const unchanged = await demo.patch<ControlDetail>('/compliance/controls/' + target.id, {
    expectedRevision: saved.revision,
    evidenceSource: { moduleKey: 'assets', description: 'Nơi tra cứu' },
  })
  assert.equal(unchanged.revision, saved.revision)
  await demo.patch('/compliance/controls/' + target.id, { expectedRevision: saved.revision, evidenceSource: null })
  assert.equal((await demo.get<ControlDetail>('/compliance/controls/' + target.id)).evidenceSource, null)
  demo.setActor({ admin: false, complianceAccess: true })
  await assert.rejects(
    demo.patch('/compliance/controls/' + target.id, {
      expectedRevision: saved.revision + 1,
      evidenceSource: null,
    }),
    /Admin/,
  )
})

test('demo gắn gỡ một quan hệ giữ tệp và từ chối PATCH cũ theo cả hai hướng', async () => {
  const demo = createComplianceDemo()
  const cat = await demo.get<Catalogue>('/compliance/controls')
  const target = cat.controls.find(row => row.code === 'A.5.2')!
  const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
  const doc = list.data.find(row => row.status === 'DRAFT')!
  assert.equal(doc.controlLinksRevision, 1)
  const path = '/compliance/controls/' + target.id + '/documents/' + doc.id
  const linked = await demo.put<{ controlLinksRevision: number }>(path)
  assert.equal(linked.controlLinksRevision, 2)
  assert.equal((await demo.put<{ controlLinksRevision: number }>(path)).controlLinksRevision, 2)
  await assert.rejects(
    demo.patch('/compliance/documents/' + doc.id, {
      controlCodes: doc.controls.map(row => row.controlCode),
      expectedControlLinksRevision: 1,
    }),
    /thay đổi/,
  )
  const newer = await demo.get<ComplianceDocument>('/compliance/documents/' + doc.id)
  await demo.delete(path)
  await assert.rejects(
    demo.patch('/compliance/documents/' + doc.id, {
      controlCodes: newer.controls.map(row => row.controlCode),
      expectedControlLinksRevision: 2,
    }),
    /thay đổi/,
  )
  const current = await demo.get<ComplianceDocument>('/compliance/documents/' + doc.id)
  assert.deepEqual(current.files, doc.files)
  assert.deepEqual(current.controls, doc.controls)
  const detail = await demo.get<any>('/compliance/controls/' + target.id + '/evidence?limit=1&page=1')
  assert.equal(detail.modules.length, 9)
  assert.equal(detail.permissions.canManageDocuments, true)
})

test('demo phát hành snapshot v2 giữ nguyên nguồn đã chụp', async () => {
  const demo = createComplianceDemo()
  const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
  const draft = list.data.find(row => row.status === 'DRAFT')!
  const cat = await demo.get<Catalogue>('/compliance/controls')
  const control = cat.controls.find(row => row.code === draft.controls[0].controlCode)!
  await demo.post('/compliance/documents/' + draft.id + '/issue', {
    effectiveFrom: '2026-12-08',
    note: 'Phê duyệt QA',
  })
  const issued = await demo.get<ComplianceDocument>('/compliance/documents/' + draft.id)
  assert.equal(issued.catalogueSnapshot?.version, 2)
  await demo.patch('/compliance/controls/' + control.id, {
    expectedRevision: control.revision,
    evidenceSource: { moduleKey: 'assets', description: 'Đã đổi' },
  })
  const historical = await demo.get<ComplianceDocument>('/compliance/documents/' + draft.id)
  assert.deepEqual(historical.controlMetadata, issued.controlMetadata)
})
