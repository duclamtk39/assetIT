import assert from 'node:assert/strict'
import test from 'node:test'
import {
  documentForm,
  documentPayload,
  soaForm,
  soaPayload,
  permissionsFor,
} from '../src/features/compliance/compliance-form'
import type { ComplianceDocument, SoaVersion } from '../src/features/compliance/types'

const document: ComplianceDocument = {
  id: 'document-1',
  documentCode: 'QT-01',
  title: 'Quy trình',
  type: 'PROCEDURE',
  status: 'DRAFT',
  version: '2.0',
  summary: 'Tóm tắt hiện tại',
  issuedAt: '2026-12-01T00:00:00.000Z',
  effectiveFrom: '2026-12-03T00:00:00.000Z',
  nextReviewAt: '2027-12-03T00:00:00.000Z',
  approvedAt: null,
  owner: { id: 'owner-current', fullName: 'Chủ sở hữu hiện tại' },
  department: { id: 'department-current', name: 'Phòng hiện tại' },
  controls: [{ controlCode: 'A.5.1' }, { controlCode: 'A.8.15' }],
  files: [],
  controlLinksRevision: 1,
}
const soa: SoaVersion = {
  id: 'soa-1',
  version: '3.0',
  status: 'DRAFT',
  scope: 'Phạm vi hiện tại',
  note: 'Ghi chú hiện tại',
  issuedAt: null,
  approvedAt: null,
  _count: { entries: 2 },
}

test('nạp tài liệu giữ owner, phòng ban, các liên kết và chuyển đủ ngày sang date input', () => {
  assert.deepEqual(documentForm(document), {
    documentCode: 'QT-01',
    title: 'Quy trình',
    type: 'PROCEDURE',
    version: '2.0',
    summary: 'Tóm tắt hiện tại',
    ownerId: 'owner-current',
    departmentId: 'department-current',
    issuedAt: '2026-12-01',
    effectiveFrom: '2026-12-03',
    nextReviewAt: '2027-12-03',
    controlCodes: ['A.5.1', 'A.8.15'],
  })
})

test('PATCH chỉ đổi tên giữ metadata và bỏ trường thay liên kết', () => {
  const form = documentForm(document)
  const payload = documentPayload({ ...form, title: ' Tên mới ' }, true, document)
  assert.deepEqual(payload, {
    title: 'Tên mới',
    type: 'PROCEDURE',
    version: '2.0',
    summary: 'Tóm tắt hiện tại',
    ownerId: 'owner-current',
    departmentId: 'department-current',
    issuedAt: '2026-12-01',
    effectiveFrom: '2026-12-03',
    nextReviewAt: '2027-12-03',
  })
  assert.equal(Object.hasOwn(payload, 'expectedControlLinksRevision'), false)
})

test('PATCH dùng null để xóa optional và [] để gỡ liên kết có chủ ý', () => {
  const payload = documentPayload(
    {
      ...documentForm(document),
      summary: '  ',
      departmentId: '',
      issuedAt: '',
      effectiveFrom: '',
      nextReviewAt: '',
      controlCodes: [],
    },
    true,
    document,
  )
  assert.equal(payload.summary, null)
  assert.equal(payload.departmentId, null)
  assert.equal(payload.issuedAt, null)
  assert.equal(payload.effectiveFrom, null)
  assert.equal(payload.nextReviewAt, null)
  assert.deepEqual(payload.controlCodes, [])
  assert.equal(payload.expectedControlLinksRevision, 1)
  assert.equal(Object.hasOwn(payload, 'documentCode'), false)
})

test('tạo tài liệu gửi mã và bỏ optional trống thay vì null', () => {
  const payload = documentPayload(
    { ...documentForm(), documentCode: ' qt-02 ', title: ' Tên ', ownerId: 'owner-1' },
    false,
  )
  assert.equal(payload.documentCode, 'QT-02')
  assert.equal(payload.title, 'Tên')
  assert.equal(payload.departmentId, undefined)
  assert.equal(payload.issuedAt, undefined)
  assert.equal(payload.effectiveFrom, undefined)
  assert.equal(payload.nextReviewAt, undefined)
  assert.deepEqual(payload.controlCodes, [])
})

test('form mới không dùng giá trị hay mảng liên kết của tài liệu trước', () => {
  const first = documentForm(document)
  first.controlCodes.push('A.5.2')
  assert.equal(document.controls.length, 2)
  assert.deepEqual(documentForm().controlCodes, [])
  assert.equal(documentForm().departmentId, '')
  assert.equal(documentForm().issuedAt, '')
})

test('metadata SoA nạp đủ dữ liệu và PATCH xóa note, không gửi trạng thái hoặc entries', () => {
  assert.deepEqual(soaForm(soa), { version: '3.0', scope: 'Phạm vi hiện tại', note: 'Ghi chú hiện tại' })
  assert.deepEqual(soaPayload({ ...soaForm(soa), version: ' 3.1 ', note: '  ' }, true), {
    version: '3.1',
    scope: 'Phạm vi hiện tại',
    note: null,
  })
  assert.equal(soaPayload({ version: '1.0', scope: 'Phạm vi', note: '' }, false).note, undefined)
})

test('UI chỉ cho phép sửa/xóa theo permissions và đóng khi response chưa có quyền', () => {
  assert.deepEqual(permissionsFor({ status: 'DRAFT' }), {
    canEdit: false,
    canDelete: false,
    editReason: 'Chưa có quyền sửa từ máy chủ.',
    deleteReason: 'Chưa có quyền xóa từ máy chủ.',
  })
  assert.deepEqual(
    permissionsFor({
      status: 'DRAFT',
      permissions: {
        canEdit: true,
        canDelete: false,
        deleteReason: 'Chỉ Admin được xóa.',
      },
    }),
    { canEdit: true, canDelete: false, deleteReason: 'Chỉ Admin được xóa.' },
  )
})
