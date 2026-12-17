import assert from 'node:assert/strict'
import test from 'node:test'
import * as forms from '../src/features/risks/risk-form'
import * as demo from '../src/features/risks/risk-demo'
const { createRiskPayload } = forms

const form = {
  assessmentId: 'assessment-1',
  title: 'Rủi ro',
  category: 'Dữ liệu',
  scenario: 'Kịch bản',
  threat: 'Đe dọa',
  vulnerability: 'Điểm yếu',
  existingControls: '',
  likelihood: '3',
  impact: '4',
  residualLikelihood: '',
  residualImpact: '',
  treatmentStrategy: 'MITIGATE',
  acceptanceRationale: '',
  ownerId: 'owner-1',
  departmentId: '',
  dueDate: '',
  nextReviewAt: '',
  assetId: '',
}

test('payload tạo rủi ro loại bỏ assetId của biểu mẫu và chuyển điểm sang số', () => {
  const payload = createRiskPayload(form)
  assert.equal(Object.hasOwn(payload, 'assetId'), false)
  assert.deepEqual(payload.assetIds, [])
  assert.equal(payload.likelihood, 3)
  assert.equal(payload.impact, 4)
  assert.equal(payload.residualLikelihood, undefined)
  assert.equal(payload.departmentId, undefined)
  assert.equal(payload.dueDate, undefined)
  assert.equal(payload.acceptanceRationale, undefined)
  assert.equal(payload.title, 'Rủi ro')
})

test('payload tạo rủi ro gửi liên kết tài sản và thông tin xử lý hợp lệ', () => {
  const payload = createRiskPayload({
    ...form,
    assetId: 'asset-1',
    residualLikelihood: '1',
    residualImpact: '2',
    treatmentStrategy: 'ACCEPT',
    acceptanceRationale: 'Đã giảm rủi ro',
    departmentId: 'department-1',
    dueDate: '2026-12-31',
    nextReviewAt: '2027-01-31',
  })
  assert.deepEqual(payload.assetIds, ['asset-1'])
  assert.deepEqual(payload.incidentIds, [])
  assert.equal(Object.hasOwn(payload, 'assetId'), false)
  assert.equal(payload.residualLikelihood, 1)
  assert.equal(payload.residualImpact, 2)
  assert.equal(payload.acceptanceRationale, 'Đã giảm rủi ro')
  assert.equal(payload.departmentId, 'department-1')
  assert.equal(payload.dueDate, '2026-12-31')
})

const storedRisk = {
  id: 'risk-1',
  riskNo: 'RR-1',
  assessment: { id: 'assessment-1' },
  title: 'Rủi ro cũ',
  category: 'Dữ liệu',
  scenario: 'Kịch bản',
  threat: 'Đe dọa',
  vulnerability: 'Điểm yếu',
  existingControls: 'Kiểm soát',
  likelihood: 3,
  impact: 4,
  residualLikelihood: 1,
  residualImpact: 2,
  treatmentStrategy: 'MITIGATE',
  acceptanceRationale: 'Căn cứ',
  owner: { id: 'owner-1' },
  department: { id: 'department-1' },
  dueDate: '2026-12-31T00:00:00.000Z',
  nextReviewAt: '2027-01-31T00:00:00.000Z',
  assets: [{ asset: { id: 'asset-1' } }, { asset: { id: 'asset-outside-page' } }],
  incidents: [{ incident: { id: 'incident-1' } }, { incident: { id: 'incident-outside-page' } }],
}

test('tạo rủi ro hỗ trợ nhiều tài sản và sự cố thay vì làm rơi liên kết', () => {
  const payload = createRiskPayload({
    ...form,
    assetIds: ['asset-1', 'asset-2'],
    incidentIds: ['incident-1', 'incident-2'],
  })
  assert.deepEqual(payload.assetIds, ['asset-1', 'asset-2'])
  assert.deepEqual(payload.incidentIds, ['incident-1', 'incident-2'])
})

test('nạp rủi ro giữ mọi liên kết và chuyển ngày ISO thành giá trị input', () => {
  const loaded = forms.loadRiskForm(storedRisk)
  assert.equal(loaded.assessmentId, 'assessment-1')
  assert.equal(loaded.ownerId, 'owner-1')
  assert.equal(loaded.departmentId, 'department-1')
  assert.equal(loaded.dueDate, '2026-12-31')
  assert.equal(loaded.nextReviewAt, '2027-01-31')
  assert.equal(loaded.residualLikelihood, 1)
  assert.equal(loaded.acceptanceRationale, 'Căn cứ')
  assert.deepEqual(loaded.assetIds, ['asset-1', 'asset-outside-page'])
  assert.deepEqual(loaded.incidentIds, ['incident-1', 'incident-outside-page'])
})

test('PATCH chỉ đổi tiêu đề không gửi trường tạo hoặc mặc định làm mất liên kết', () => {
  const initial = forms.loadRiskForm(storedRisk)
  assert.deepEqual(forms.updateRiskPayload({ ...initial, title: 'Tiêu đề mới' }, initial), { title: 'Tiêu đề mới' })
  assert.deepEqual(forms.updateRiskPayload(initial, initial), {})
})

test('PATCH cho phép xóa optional và gỡ nhiều liên kết bằng null và mảng rỗng', () => {
  const initial = forms.loadRiskForm(storedRisk)
  const payload = forms.updateRiskPayload(
    {
      ...initial,
      existingControls: '',
      departmentId: '',
      dueDate: '',
      nextReviewAt: '',
      acceptanceRationale: '',
      residualLikelihood: '',
      residualImpact: '',
      assetIds: [],
      incidentIds: [],
    },
    initial,
  )
  assert.deepEqual(payload, {
    existingControls: null,
    departmentId: null,
    dueDate: null,
    nextReviewAt: null,
    acceptanceRationale: null,
    residualLikelihood: null,
    residualImpact: null,
    assetIds: [],
    incidentIds: [],
  })
})

test('đổi thứ tự liên kết không tạo PATCH và chỉ thay đúng mảng được chỉnh', () => {
  const initial = forms.loadRiskForm(storedRisk)
  assert.deepEqual(forms.updateRiskPayload({ ...initial, assetIds: ['asset-outside-page', 'asset-1'] }, initial), {})
  assert.deepEqual(forms.updateRiskPayload({ ...initial, incidentIds: ['incident-new'] }, initial), {
    incidentIds: ['incident-new'],
  })
})

test('form rủi ro chặn cặp điểm còn lại không đầy đủ', () => {
  const initial = forms.loadRiskForm(storedRisk)
  assert.throws(() => forms.updateRiskPayload({ ...initial, residualImpact: '' }, initial), /đủ cặp/)
})

const storedAssessment = {
  id: 'assessment-1',
  assessmentNo: 'DG-1',
  status: 'DRAFT',
  title: 'Đợt cũ',
  scope: 'Toàn công ty',
  description: 'Mô tả',
  methodology: 'CUSTOM_METHOD',
  owner: { id: 'owner-1' },
  approver: { id: 'approver-1' },
  department: { id: 'department-1' },
  startDate: '2026-12-01T00:00:00.000Z',
  targetDate: '2026-12-31T00:00:00.000Z',
  nextReviewAt: '2027-02-01T00:00:00.000Z',
}

test('đợt đánh giá nạp đủ metadata/ngày và PATCH một trường giữ mọi trường khác', () => {
  const initial = forms.loadAssessmentForm(storedAssessment)
  assert.equal(initial.methodology, 'CUSTOM_METHOD')
  assert.equal(initial.startDate, '2026-12-01')
  assert.equal(initial.targetDate, '2026-12-31')
  assert.equal(initial.nextReviewAt, '2027-02-01')
  assert.equal(initial.approverId, 'approver-1')
  assert.deepEqual(forms.updateAssessmentPayload({ ...initial, title: 'Đợt mới' }, initial), { title: 'Đợt mới' })
  assert.deepEqual(
    forms.updateAssessmentPayload({ ...initial, approverId: '', description: '', targetDate: '' }, initial),
    {
      approverId: null,
      description: null,
      targetDate: null,
    },
  )
})

test('đợt đánh giá kiểm tra ngày và người độc lập sau khi ghép dữ liệu', () => {
  const initial = forms.loadAssessmentForm(storedAssessment)
  assert.throws(() => forms.updateAssessmentPayload({ ...initial, ownerId: initial.approverId }, initial), /độc lập/)
  assert.throws(() => forms.updateAssessmentPayload({ ...initial, targetDate: '2026-11-30' }, initial), /ngày bắt đầu/)
})

test('control nạp đầy đủ và cập nhật metadata giữ hiệu lực bằng 0', () => {
  const initial = forms.loadControlForm({
    title: 'Mã hóa',
    controlCode: 'A.8.24',
    description: 'Mô tả',
    framework: 'ISO',
    status: 'PARTIAL',
    effectiveness: 0,
    evidence: 'Bằng chứng',
  })
  assert.equal(initial.effectiveness, 0)
  assert.deepEqual(forms.updateControlPayload({ ...initial, title: 'Mã hóa mới' }, initial), { title: 'Mã hóa mới' })
  assert.deepEqual(
    forms.updateControlPayload(
      { ...initial, controlCode: '', description: '', framework: '', effectiveness: '', evidence: '' },
      initial,
    ),
    {
      controlCode: null,
      description: null,
      framework: null,
      effectiveness: null,
      evidence: null,
    },
  )
})

const storedTreatment = {
  id: 'treatment-1',
  title: 'Diễn tập',
  description: 'Mô tả',
  dueDate: '2026-12-31T00:00:00.000Z',
  assignee: { id: 'it-1' },
  status: 'COMPLETED',
  progress: 100,
  outcome: 'Đã kiểm tra',
  completedAt: '2026-12-02T10:00:00.000Z',
}

test('sửa metadata treatment không gửi lại progress/status/outcome/completedAt', () => {
  const initial = forms.loadTreatmentForm(storedTreatment)
  assert.equal(initial.status, 'COMPLETED')
  assert.equal(initial.progress, 100)
  assert.equal(initial.outcome, 'Đã kiểm tra')
  assert.equal(initial.dueDate, '2026-12-31')
  assert.deepEqual(
    forms.updateTreatmentPayload({ ...initial, title: 'Diễn tập mới', dueDate: '2027-01-01' }, initial, false),
    {
      title: 'Diễn tập mới',
      dueDate: '2027-01-01',
    },
  )
})

test('chỉ canReassign mới đưa assigneeId vào PATCH treatment', () => {
  const initial = forms.loadTreatmentForm(storedTreatment)
  assert.deepEqual(forms.updateTreatmentPayload({ ...initial, assigneeId: 'other' }, initial, false), {})
  assert.deepEqual(forms.updateTreatmentPayload({ ...initial, assigneeId: 'other' }, initial, true), {
    assigneeId: 'other',
  })
})

test('hoàn tất treatment bắt buộc kết quả và sửa mô tả có thể null-clear', () => {
  const initial = forms.loadTreatmentForm({ ...storedTreatment, status: 'IN_PROGRESS', progress: 60, outcome: null })
  assert.throws(
    () => forms.updateTreatmentPayload({ ...initial, status: 'COMPLETED', progress: 100 }, initial, false),
    /kết quả/,
  )
  assert.deepEqual(forms.updateTreatmentPayload({ ...initial, description: '' }, initial, false), { description: null })
  assert.deepEqual(
    forms.updateTreatmentPayload(
      { ...initial, status: 'COMPLETED', progress: 100, outcome: 'Đã kiểm tra' },
      initial,
      false,
    ),
    {
      status: 'COMPLETED',
      progress: 100,
      outcome: 'Đã kiểm tra',
    },
  )
})

test('demo đợt có rủi ro hoặc lịch sử không được xóa, đợt khóa không được quản lý rủi ro', () => {
  assert.equal(demo.demoAssessmentPermissions({ status: 'DRAFT', _count: { risks: 0 }, reviews: [] }).canDelete, true)
  assert.equal(demo.demoAssessmentPermissions({ status: 'DRAFT', _count: { risks: 1 }, reviews: [] }).canDelete, false)
  assert.equal(
    demo.demoAssessmentPermissions({ status: 'DRAFT', _count: { risks: 0 }, reviews: [{ id: 'review' }] }).canDelete,
    false,
  )
  for (const status of ['IN_REVIEW', 'CLOSED', 'CANCELLED'])
    assert.equal(demo.demoAssessmentPermissions({ status }).canManageRisks, false)
  assert.equal(demo.demoAssessmentPermissions({ status: 'APPROVED' }).canManageRisks, true)
})

test('demo đợt trở lại nháp vẫn giữ rào xóa theo mốc lịch sử', () => {
  for (const timestamp of ['submittedAt', 'approvedAt', 'closedAt']) {
    const assessment = { status: 'DRAFT', _count: { risks: 0 }, reviews: [], [timestamp]: '2026-12-01T10:00:00.000Z' }
    assert.equal(demo.demoAssessmentPermissions(assessment).canDelete, false)
  }
})

test('demo không xóa rủi ro để vượt qua lịch sử hoặc hành động đã bắt đầu', () => {
  const risk = { status: 'ASSESSED', assessment: { status: 'DRAFT' }, reviews: [], treatments: [] }
  assert.equal(demo.demoRiskPermissions(risk).canDelete, true)
  for (const treatment of [
    { status: 'IN_PROGRESS', progress: 0 },
    { status: 'PLANNED', progress: 1 },
    { status: 'PLANNED', progress: 0, outcome: 'Kết quả' },
    { status: 'PLANNED', progress: 0, completedAt: '2026-12-01' },
  ])
    assert.equal(demo.demoRiskPermissions({ ...risk, treatments: [treatment] }).canDelete, false)
  assert.equal(demo.demoRiskPermissions({ ...risk, reviews: [{ id: 'review' }] }).canDelete, false)
  assert.equal(demo.demoRiskPermissions({ ...risk, status: 'ACCEPTED' }).canEdit, false)
  assert.equal(demo.demoRiskPermissions({ ...risk, assessment: { status: 'IN_REVIEW' } }).canEdit, false)
})

test('demo metadata treatment giữ workflow còn thay tiến độ mới đồng bộ trạng thái risk', () => {
  assert.equal(
    demo.demoRiskStatusAfterTreatments('TREATING', [{ status: 'PLANNED', progress: 0 }]),
    'TREATMENT_PLANNED',
  )
  assert.equal(demo.demoRiskStatusAfterTreatments('TREATING', [{ status: 'COMPLETED', progress: 100 }]), 'MONITORING')
  assert.equal(demo.demoRiskStatusAfterTreatments('ACCEPTED', [{ status: 'PLANNED', progress: 0 }]), 'ACCEPTED')
})

test('các form tạo chặn khoảng trắng và cùng quy tắc với form sửa', () => {
  const assessment = forms.loadAssessmentForm(storedAssessment)
  assert.throws(() => forms.createAssessmentPayload({ ...assessment, title: '   ' }), /bắt buộc/)
  assert.throws(() => forms.createRiskPayload({ ...form, title: '   ' }), /bắt buộc/)
  const control = forms.loadControlForm({ title: 'Kiểm soát', status: 'PLANNED' })
  assert.throws(() => forms.createControlPayload({ ...control, title: ' ' }), /bắt buộc/)
  const treatment = forms.loadTreatmentForm(storedTreatment)
  assert.throws(() => forms.createTreatmentPayload({ ...treatment, title: ' ' }), /bắt buộc/)
  assert.deepEqual(forms.createTreatmentPayload(treatment), {
    title: 'Diễn tập',
    description: 'Mô tả',
    assigneeId: 'it-1',
    dueDate: '2026-12-31',
  })
})

test('form chặn điểm và tỷ lệ ngoài miền hợp lệ', () => {
  const initial = forms.loadRiskForm(storedRisk)
  assert.throws(() => forms.updateRiskPayload({ ...initial, likelihood: 6 }, initial), /1.*5/)
  const control = forms.loadControlForm({ title: 'Kiểm soát', status: 'PLANNED' })
  assert.throws(() => forms.updateControlPayload({ ...control, effectiveness: 101 }, control), /0.*100/)
  const treatment = forms.loadTreatmentForm(storedTreatment)
  assert.throws(() => forms.updateTreatmentPayload({ ...treatment, progress: -1 }, treatment, false), /0.*100/)
})

test('demo chỉ tính hành động còn hiệu lực khi đồng bộ trạng thái', () => {
  assert.equal(demo.demoRiskStatusAfterTreatments('TREATING', [{ status: 'CANCELLED', progress: 10 }]), 'MONITORING')
  assert.equal(
    demo.demoRiskStatusAfterTreatments('TREATING', [
      { status: 'COMPLETED', progress: 100 },
      { status: 'PLANNED', progress: 0 },
    ]),
    'TREATMENT_PLANNED',
  )
})

test('lookup giữ đối tượng đã liên kết ngoài trang hiện tại và loại trùng ID', () => {
  assert.deepEqual(
    forms.mergeLinkedOptions(
      [{ id: 'a', label: 'A' }],
      [
        { id: 'a', label: 'Cũ' },
        { id: 'b', label: 'B' },
      ],
    ),
    [
      { id: 'a', label: 'A' },
      { id: 'b', label: 'B' },
    ],
  )
})

test('demo chặn đưa treatment IN_PROGRESS về PLANNED để lấy lại quyền xóa', () => {
  const current = { ...storedTreatment, status: 'IN_PROGRESS', progress: 25, outcome: null, completedAt: null }
  assert.throws(
    () =>
      demo.mergeDemoTreatment(current, { status: 'PLANNED', progress: 0, outcome: null }, '2026-12-05T00:00:00.000Z'),
    /đã bắt đầu/,
  )
  assert.equal(current.status, 'IN_PROGRESS')
  assert.equal(current.progress, 25)
  assert.equal(
    demo.demoRiskPermissions({ status: 'TREATING', assessment: { status: 'DRAFT' }, treatments: [current] }).canDelete,
    false,
  )
})

test('demo chặn xóa dấu tiến độ của treatment PLANNED đã bắt đầu', () => {
  const current = { ...storedTreatment, status: 'PLANNED', progress: 10, outcome: null, completedAt: null }
  assert.throws(() => demo.mergeDemoTreatment(current, { progress: 0 }, '2026-12-05T00:00:00.000Z'), /đã bắt đầu/)
  assert.equal(current.progress, 10)
})

test('demo không cho null hoặc khoảng trắng xóa outcome đã ghi nhận', () => {
  const current = { ...storedTreatment, status: 'IN_PROGRESS', progress: 25, completedAt: null }
  for (const outcome of [null, '', ' \t\n '])
    assert.throws(() => demo.mergeDemoTreatment(current, { outcome }, '2026-12-05T00:00:00.000Z'), /xóa kết quả/)
  assert.equal(current.outcome, 'Đã kiểm tra')
})

test('demo sửa metadata hợp lệ giữ nguyên workflow và timestamp hoàn tất', () => {
  const updated = demo.mergeDemoTreatment(
    storedTreatment,
    { title: 'Diễn tập mới', description: null, dueDate: '2027-01-01' },
    '2026-12-05T00:00:00.000Z',
  )
  assert.equal(updated.title, 'Diễn tập mới')
  assert.equal(updated.description, null)
  assert.equal(updated.dueDate, '2027-01-01')
  assert.equal(updated.status, 'COMPLETED')
  assert.equal(updated.progress, 100)
  assert.equal(updated.outcome, 'Đã kiểm tra')
  assert.equal(updated.completedAt, '2026-12-02T10:00:00.000Z')
  assert.equal(storedTreatment.title, 'Diễn tập')
})

test('demo đổi trạng thái rồi hoàn tất lại không xóa hoặc thay timestamp cũ', () => {
  const cancelled = demo.mergeDemoTreatment(storedTreatment, { status: 'CANCELLED' }, '2026-12-05T00:00:00.000Z')
  assert.equal(cancelled.completedAt, '2026-12-02T10:00:00.000Z')
  const completed = demo.mergeDemoTreatment(cancelled, { status: 'COMPLETED' }, '2026-12-06T00:00:00.000Z')
  assert.equal(completed.completedAt, '2026-12-02T10:00:00.000Z')
  assert.equal(completed.outcome, 'Đã kiểm tra')
  assert.equal(
    demo.demoRiskPermissions({ status: 'MONITORING', assessment: { status: 'DRAFT' }, treatments: [completed] })
      .canDelete,
    false,
  )
})

test('demo chặn PLANNED khi treatment có lịch sử hoàn tất', () => {
  const current = { ...storedTreatment, status: 'IN_PROGRESS', progress: 0, outcome: null }
  assert.throws(
    () =>
      demo.mergeDemoTreatment(current, { status: 'PLANNED', progress: 0, outcome: null }, '2026-12-05T00:00:00.000Z'),
    /đã bắt đầu/,
  )
  assert.equal(current.completedAt, '2026-12-02T10:00:00.000Z')
})

test('demo hoàn tất lần đầu buộc outcome và đặt progress 100 cùng timestamp', () => {
  const current = { ...storedTreatment, status: 'IN_PROGRESS', progress: 25, outcome: null, completedAt: null }
  assert.throws(() => demo.mergeDemoTreatment(current, { status: 'COMPLETED' }, '2026-12-05T00:00:00.000Z'), /kết quả/)
  const completed = demo.mergeDemoTreatment(
    current,
    { status: 'COMPLETED', progress: 25, outcome: ' Đã kiểm tra lại ' },
    '2026-12-05T00:00:00.000Z',
  )
  assert.equal(completed.status, 'COMPLETED')
  assert.equal(completed.progress, 100)
  assert.equal(completed.outcome, 'Đã kiểm tra lại')
  assert.equal(completed.completedAt, '2026-12-05T00:00:00.000Z')
})

test('demo treatment hoàn tất không được sửa riêng tiến độ xuống dưới 100', () => {
  assert.throws(() => demo.mergeDemoTreatment(storedTreatment, { progress: 90 }, '2026-12-05T00:00:00.000Z'), /100/)
})

test('demo metadata treatment hoàn tất cũ thiếu timestamp không tạo lịch sử mới', () => {
  const current = { ...storedTreatment, completedAt: null }
  const updated = demo.mergeDemoTreatment(current, { title: 'Sửa tên' }, '2026-12-05T00:00:00.000Z')
  assert.equal(updated.completedAt ?? null, null)
  assert.equal(updated.status, 'COMPLETED')
  assert.equal(updated.progress, 100)
  assert.equal(updated.outcome, 'Đã kiểm tra')
})

test('demo tạo treatment pristine và sửa metadata vẫn cho phép xóa', () => {
  const created = demo.mergeDemoTreatment(
    undefined,
    { title: 'Kế hoạch mới', dueDate: '2026-12-31', assigneeId: 'it-1' },
    '2026-12-05T00:00:00.000Z',
  )
  const updated = demo.mergeDemoTreatment(created, { title: 'Kế hoạch đã sửa' }, '2026-12-06T00:00:00.000Z')
  assert.equal(updated.title, 'Kế hoạch đã sửa')
  assert.equal(updated.dueDate, '2026-12-31')
  assert.equal(updated.status, 'PLANNED')
  assert.equal(updated.progress, 0)
  assert.equal(updated.outcome ?? null, null)
  assert.equal(updated.completedAt ?? null, null)
  assert.equal(
    demo.demoRiskPermissions({ status: 'TREATMENT_PLANNED', assessment: { status: 'DRAFT' }, treatments: [updated] })
      .canDelete,
    true,
  )
})
