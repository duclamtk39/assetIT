import type { EvidenceSource, EvidenceSourceInput } from './types'

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const identifier = (value: string | null) => {
  if (!value || !uuid.test(value)) throw new Error('Liên kết có UUID không hợp lệ.')
  return value
}
const parameters = (search: string) => {
  const params = new URLSearchParams(search)
  for (const key of ['document', 'mode', 'control'])
    if (params.getAll(key).length > 1) throw new Error('Liên kết có tham số trùng.')
  return params
}
export type DocumentLink =
  { documentId: string; mode: 'view' | 'edit'; controlId?: string } | { mode: 'create'; controlId?: string }

export function parseDocumentLink(search: string): DocumentLink | null {
  const params = parameters(search)
  if (!params.has('document') && !params.has('mode')) {
    if (params.has('control')) identifier(params.get('control'))
    return null
  }
  const mode = params.get('mode') || 'view'
  const controlId = params.has('control') ? identifier(params.get('control')) : undefined
  if (mode === 'create' && !params.has('document')) return { mode, ...(controlId ? { controlId } : {}) }
  if (mode !== 'view' && mode !== 'edit') throw new Error('Chế độ mở tài liệu không hợp lệ.')
  return { documentId: identifier(params.get('document')), mode, ...(controlId ? { controlId } : {}) }
}
export function parseControlLink(search: string): string | null {
  const params = parameters(search)
  return params.has('control') ? identifier(params.get('control')) : null
}
export function controlRoute(id: string): string {
  return '/compliance/controls?control=' + identifier(id)
}
export function documentRoute(id: string | null, mode: 'view' | 'edit' | 'create', controlId?: string): string {
  const params = new URLSearchParams()
  if (id !== null) params.set('document', identifier(id))
  if ((mode === 'create') !== (id === null)) throw new Error('Chế độ mở tài liệu không hợp lệ.')
  params.set('mode', mode)
  if (controlId) params.set('control', identifier(controlId))
  return '/compliance/documents?' + params
}

export const evidenceModules = [
  { moduleKey: 'assets', module: 'Sổ tài sản', route: '/assets' },
  { moduleKey: 'assignments', module: 'Cấp phát & Thu hồi', route: '/assignments' },
  { moduleKey: 'barcode', module: 'Nhập kho', route: '/barcode' },
  { moduleKey: 'vendors', module: 'Nhà cung cấp', route: '/vendors' },
  { moduleKey: 'maintenance', module: 'Bảo trì & Sự cố', route: '/maintenance' },
  { moduleKey: 'settings', module: 'Sao lưu và khôi phục', route: '/settings' },
  { moduleKey: 'audit', module: 'Lịch sử / Audit', route: '/audit' },
  { moduleKey: 'disposals', module: 'Thanh lý & Hủy bỏ', route: '/disposals' },
  { moduleKey: 'discovery', module: 'Khám phá & Agent', route: '/discovery' },
] as const

export function sourceInput(value: unknown): EvidenceSourceInput | null {
  if (value === null) return null
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(key => key !== 'moduleKey' && key !== 'description')
  )
    throw new Error('Nguồn tham chiếu phải gồm phân hệ và mô tả.')
  const source = value as { moduleKey?: unknown; description?: unknown }
  const module = evidenceModules.find(item => item.moduleKey === source.moduleKey)
  const description = typeof source.description === 'string' ? source.description.trim() : ''
  if (
    !module ||
    !description ||
    [...description].length > 1000 ||
    description.includes('\0') ||
    /[<>]|\b(?:[a-z][a-z\d+.-]*:\/\/|(?:javascript|data|mailto):|www\.)/iu.test(description)
  )
    throw new Error('Chọn phân hệ hợp lệ và mô tả văn bản từ 1 đến 1.000 ký tự.')
  return { moduleKey: module.moduleKey, description }
}

export function sourceRouteReason(source: EvidenceSource, role: string): string | undefined {
  if (!evidenceModules.some(module => module.moduleKey === source.moduleKey && module.route === source.route))
    return 'Đích lịch sử này không còn được hỗ trợ. Thông tin gốc vẫn được giữ bên dưới.'
  if (
    ['maintenance', 'settings', 'disposals', 'discovery'].includes(source.moduleKey) &&
    !['Admin', 'IT'].includes(role)
  )
    return 'Tài khoản chưa có quyền mở phân hệ này.'
  return undefined
}
