import assert from 'node:assert/strict'
import test from 'node:test'
import { canAccessCompliance } from '../src/routing/access'

test('màn hình ISO cho Admin và người có quyền ISO rõ ràng', () => {
  assert.equal(canAccessCompliance({ role: 'Admin' }), true)
  assert.equal(canAccessCompliance({ role: 'IT', complianceAccess: true }), true)
  assert.equal(canAccessCompliance({ role: 'HCNS', complianceAccess: true }), true)
})

test('màn hình ISO không tự mở cho vai trò khác hoặc phiên chưa có quyền', () => {
  assert.equal(canAccessCompliance({ role: 'IT' }), false)
  assert.equal(canAccessCompliance({ role: 'HCNS', complianceAccess: false }), false)
  assert.equal(canAccessCompliance(undefined), false)
})
