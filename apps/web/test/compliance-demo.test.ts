import assert from 'node:assert/strict'
import test from 'node:test'
import { createComplianceDemo } from '../src/features/compliance/compliance-demo'
import type {
  Catalogue,
  ComplianceDocument,
  ComplianceSummary,
  SoaDetail,
  SoaVersion,
} from '../src/features/compliance/types'

test('demo nạp đủ catalogue thật và sửa metadata SoA giữ nguyên quyết định', async () => {
  const demo = createComplianceDemo()
  const cat = await demo.get<Catalogue>('/compliance/controls')
  assert.equal(cat.controls.length, 93)
  assert.equal(new Set(cat.controls.map(item => item.code)).size, 93)
  const soa = await demo.post<SoaVersion>('/compliance/soa', { version: '2.0', scope: 'Phạm vi', note: 'Ghi chú' })
  await demo.patch(`/compliance/soa/${soa.id}/entries/A.5.1`, {
    decision: 'APPLICABLE',
    justification: 'Áp dụng thử',
    implementation: 'PLANNED',
  })
  await demo.patch(`/compliance/soa/${soa.id}`, { version: '2.1', note: null })
  const saved = await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)
  assert.equal(saved.version, '2.1')
  assert.equal(saved.note, null)
  assert.equal(saved.entries.find(item => item.code === 'A.5.1')?.entry?.justification, 'Áp dụng thử')
  assert.equal(saved.permissions?.canEdit, true)
})

test('demo gỡ quyết định cập nhật count và chặn ban hành thiếu quyết định theo tập hiện hành', async () => {
  const demo = createComplianceDemo()
  const soa = await demo.post<SoaVersion>('/compliance/soa', { version: '2.0', scope: 'Phạm vi' })
  await demo.patch(`/compliance/soa/${soa.id}/entries/A.5.1`, {
    decision: 'APPLICABLE',
    justification: 'Thử',
    implementation: 'PLANNED',
  })
  await demo.delete(`/compliance/soa/${soa.id}/entries/A.5.1`)
  const versions = await demo.get<SoaVersion[]>('/compliance/soa')
  assert.equal(versions.find(item => item.id === soa.id)?._count?.entries, 0)
  const live = await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)
  await assert.rejects(
    demo.post(`/compliance/soa/${soa.id}/issue`, { issuedAt: '2026-12-05', note: 'Thử' }),
    new RegExp(String(live.entries.length)),
  )
  await demo.delete(`/compliance/soa/${soa.id}`)
  await assert.rejects(demo.get(`/compliance/soa/${soa.id}`), /Không tìm thấy/)
})

test('demo sửa tài liệu giữ tệp và liên kết, null-clear optional và mã immutable', async () => {
  const demo = createComplianceDemo()
  const record = await demo.post<ComplianceDocument>('/compliance/documents', {
    documentCode: 'QA-01',
    title: 'Tài liệu',
    type: 'PROCEDURE',
    version: '1.0',
    ownerId: 'demo-owner',
    departmentId: 'demo-department',
    summary: 'Cũ',
    effectiveFrom: '2026-12-01',
    controlCodes: ['A.5.1', 'A.8.15'],
  })
  await demo.patch(`/compliance/documents/${record.id}`, {
    title: 'Tên mới',
    documentCode: 'THAY-MA',
    summary: null,
    departmentId: null,
  })
  const saved = await demo.get<ComplianceDocument>(`/compliance/documents/${record.id}`)
  assert.equal(saved.documentCode, 'QA-01')
  assert.equal(saved.summary, null)
  assert.equal(saved.department, null)
  assert.equal(saved.effectiveFrom, '2026-12-01')
  assert.deepEqual(saved.controls, [{ controlCode: 'A.5.1' }, { controlCode: 'A.8.15' }])
  assert.equal(saved.permissions?.canDelete, true)
  await demo.delete(`/compliance/documents/${record.id}`)
  const sum = await demo.get<ComplianceSummary>('/compliance/summary')
  assert.equal(sum.documentsByStatus.find(item => item.label === 'DRAFT')?.count, 1)
})

test('demo cấp permissions theo actor, non-Admin vẫn sửa/gỡ tệp nhưng không xóa hồ sơ', async () => {
  const demo = createComplianceDemo({ admin: false })
  const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
  const record = list.data.find(item => item.status === 'DRAFT')!
  assert.equal(record.permissions?.canEdit, true)
  assert.equal(record.permissions?.canDelete, false)
  await assert.rejects(demo.delete(`/compliance/documents/${record.id}`), /Admin/)
  await demo.patch(`/compliance/documents/${record.id}`, { title: 'Đã sửa' })
  await demo.delete(`/compliance/files/${record.files[0].id}`)
  assert.equal((await demo.get<ComplianceDocument>(`/compliance/documents/${record.id}`)).files.length, 0)
})

test('demo hồ sơ đã ban hành khóa sửa/xóa và không làm mất tài liệu khác', async () => {
  const demo = createComplianceDemo()
  const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
  const draft = list.data.find(item => item.status === 'DRAFT')!
  const issued = list.data.find(item => item.status === 'ISSUED')!
  assert.equal(issued.permissions?.canEdit, false)
  assert.equal(issued.permissions?.canDelete, false)
  await assert.rejects(demo.patch(`/compliance/documents/${issued.id}`, { title: 'Không lưu' }), /nháp/)
  await assert.rejects(demo.delete(`/compliance/documents/${issued.id}`), /nháp/)
  await demo.delete(`/compliance/documents/${draft.id}`)
  assert.deepEqual((await demo.get<ComplianceDocument>(`/compliance/documents/${issued.id}`)).files, issued.files)
})

test('demo từ chối metadata rỗng, ngày ngược và mã kiểm soát sai trước khi thay đổi hồ sơ', async () => {
  const demo = createComplianceDemo()
  const soa = (await demo.get<SoaVersion[]>('/compliance/soa'))[0]
  await assert.rejects(demo.patch(`/compliance/soa/${soa.id}`, { version: ' ' }), /không được để trống/)
  const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
  const record = list.data.find(item => item.status === 'DRAFT')!
  await assert.rejects(demo.patch(`/compliance/documents/${record.id}`, { title: ' ' }), /không được để trống/)
  await assert.rejects(
    demo.patch(`/compliance/documents/${record.id}`, {
      title: 'Không ghi nửa chừng',
      effectiveFrom: '2026-12-10',
      nextReviewAt: '2026-12-09',
    }),
    /soát xét/,
  )
  await assert.rejects(demo.patch(`/compliance/documents/${record.id}`, { controlCodes: ['A.5.999'] }), /kiểm soát/)
  assert.deepEqual(await demo.get<ComplianceDocument>(`/compliance/documents/${record.id}`), record)
  assert.equal((await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)).version, soa.version)
})

test('demo ban hành đủ tập hiện hành rồi khóa sửa, giữ catalogue và count trung thực', async () => {
  const demo = createComplianceDemo()
  const soa = (await demo.get<SoaVersion[]>('/compliance/soa'))[0]
  const cat = await demo.get<Catalogue>('/compliance/controls')
  for (const control of cat.controls)
    await demo.patch(`/compliance/soa/${soa.id}/entries/${control.code}`, {
      decision: 'APPLICABLE',
      justification: 'Minh họa đủ kiểm soát.',
      implementation: 'PLANNED',
    })
  await demo.post(`/compliance/soa/${soa.id}/issue`, { issuedAt: '2026-12-05', note: 'Phê duyệt minh họa' })
  const issued = await demo.get<SoaDetail>(`/compliance/soa/${soa.id}`)
  assert.equal(issued._count?.entries, cat.controls.length)
  assert.equal(issued.permissions?.canEdit, false)
  await assert.rejects(demo.delete(`/compliance/soa/${soa.id}/entries/A.5.1`), /nháp/)
  const updated = await demo.get<Catalogue>('/compliance/controls')
  assert.equal(updated.controls.filter(item => item.decision).length, cat.controls.length)
  assert.equal(
    (await demo.get<ComplianceSummary>('/compliance/summary')).soa?.applicable,
    issued.catalogueSnapshot?.controls.length,
  )
})

test('demo tải tệp bằng blob, xóa draft thu hồi blob và không gọi fetch', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => {
    calls++
    throw new Error('Không được gọi API thật trong demo')
  }
  try {
    const demo = createComplianceDemo()
    const list = await demo.get<{ data: ComplianceDocument[] }>('/compliance/documents')
    const record = list.data.find(item => item.status === 'DRAFT')!
    const file = await demo.upload<{ id: string }>(
      `/compliance/documents/${record.id}/files`,
      new File(['Nội dung demo'], 'demo.txt', { type: 'text/plain' }),
    )
    assert.match(demo.fileUrl(file.id), /^blob:/)
    await demo.delete(`/compliance/documents/${record.id}`)
    assert.equal(demo.fileUrl(file.id), '')
    assert.equal(calls, 0)
  } finally {
    globalThis.fetch = originalFetch
  }
})
