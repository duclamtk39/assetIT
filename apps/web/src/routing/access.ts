export function canAccessCompliance(user?: { role: string; complianceAccess?: boolean }) {
  return user?.role === 'Admin' || user?.complianceAccess === true
}
