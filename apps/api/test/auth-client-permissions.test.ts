import assert from 'node:assert/strict'
import test from 'node:test'
import { AuthService } from '../src/auth/auth.service'

const user = {
  id: 'user-1',
  username: 'iso-editor',
  fullName: 'Người phụ trách ISO',
  email: 'iso@example.test',
  role: 'IT',
  mustChangePassword: false,
  departmentId: 'department-1',
  complianceAccess: true,
}

test('thông tin phiên truyền quyền ISO được cấp cho tài khoản không phải Admin', () => {
  const result = AuthService.prototype.toClientUser(user)
  assert.equal(result.role, 'IT')
  assert.equal((result as Record<string, unknown>).complianceAccess, true)
  assert.equal(Object.hasOwn(result, 'passwordHash'), false)
})

test('thông tin phiên không tự cấp quyền ISO khi tài khoản chưa được cấp', () => {
  const result = AuthService.prototype.toClientUser({ ...user, complianceAccess: false })
  assert.equal((result as Record<string, unknown>).complianceAccess, false)
})

for (const complianceAccess of [true, false]) {
  test(`thông tin phiên HCNS giữ quyền ISO ${complianceAccess}`, () => {
    const result = AuthService.prototype.toClientUser({ ...user, role: 'HCNS', complianceAccess })
    assert.equal(result.role, 'HCNS')
    assert.equal(result.complianceAccess, complianceAccess)
  })
}

for (const role of ['IT', 'HCNS']) {
  test(`thông tin phiên ${role} thiếu cờ không tự cấp quyền ISO`, () => {
    const { complianceAccess: _omitted, ...withoutGrant } = user
    const result = AuthService.prototype.toClientUser({ ...withoutGrant, role })
    assert.equal(result.role, role)
    assert.equal(result.complianceAccess, false)
  })
}
