import assert from 'node:assert/strict'
import test from 'node:test'
import { controlForm, controlPayload, permissionsFor } from '../src/features/compliance/compliance-form'
import type { ControlDetail } from '../src/features/compliance/types'

const record: ControlDetail = {
  id: '00000000-0000-4000-8000-000000000001',
  code: 'CUSTOM.1',
  theme: 'PEOPLE',
  title: 'Custom',
  titleVi: 'Tùy chỉnh',
  revision: 7,
  sortOrder: 9,
  references: { soaEntries: 1, soaSnapshots: 0, documents: 0, riskControls: 0, total: 1 },
  permissions: { canEdit: true, canDelete: false },
  evidenceSource: null,
}

test('control create form normalizes ASCII code and preserves trimmed Unicode titles', () => {
  const empty = controlForm()
  assert.deepEqual(empty, { code: '', theme: 'ORGANIZATIONAL', title: '', titleVi: '' })
  assert.deepEqual(
    controlPayload({ ...empty, code: ' ctrl-a.1 ', title: ' English ', titleVi: ' Kiểm soát nội bộ ' }),
    {
      code: 'CTRL-A.1',
      theme: 'ORGANIZATIONAL',
      title: 'English',
      titleVi: 'Kiểm soát nội bộ',
    },
  )
  assert.equal(
    (controlPayload({ ...empty, code: 'A'.repeat(80), title: '😀'.repeat(250), titleVi: 'Việt' }) as any).title.length,
    500,
  )
})

test('control edit payload uses fresh detail revision and sends only mutable fields', () => {
  const form = controlForm(record)
  assert.equal(form.code, record.code)
  const payload = controlPayload({ ...form, code: 'DO-NOT-SEND', titleVi: ' Đã sửa ' }, record)
  assert.deepEqual(payload, { theme: 'PEOPLE', title: 'Custom', titleVi: 'Đã sửa', expectedRevision: 7 })
  form.title = 'Local only'
  assert.equal(record.title, 'Custom')
  assert.deepEqual(permissionsFor({}), {
    canEdit: false,
    canDelete: false,
    editReason: 'Chưa có quyền sửa từ máy chủ.',
    deleteReason: 'Chưa có quyền xóa từ máy chủ.',
  })
})

for (const field of ['title', 'titleVi'] as const) {
  test(`control form rejects NUL in ${field} before create or update submission`, () => {
    const form = { ...controlForm(record), [field]: 'Tên\u0000không hợp lệ' }
    assert.throws(() => controlPayload(form), /Tên kiểm soát/)
    assert.throws(() => controlPayload(form, record), /Tên kiểm soát/)
  })
}

test('control form rejects malformed code, theme, names and missing revision before submission', () => {
  for (const code of ['', ' ', 'A'.repeat(81), 'A B', 'MÃ', 'ß', 'ı'])
    assert.throws(() => controlPayload({ ...controlForm(record), code }))
  for (const value of [undefined, null, '', ' ', '😀'.repeat(251), 12]) {
    assert.throws(() => controlPayload({ ...controlForm(record), title: value } as any))
    assert.throws(() => controlPayload({ ...controlForm(record), titleVi: value } as any))
  }
  for (const theme of [undefined, null, '', 'OTHER'])
    assert.throws(() => controlPayload({ ...controlForm(record), theme } as any))
  assert.throws(() => controlPayload(controlForm(record), { ...record, revision: undefined } as any))
})
