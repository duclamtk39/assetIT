import { BadRequestException } from '@nestjs/common'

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

export type EvidenceModuleKey = (typeof evidenceModules)[number]['moduleKey']
export type EvidenceSourceInput = { moduleKey: EvidenceModuleKey; description: string }
export type EvidenceSource = { moduleKey: string; module: string; route: string; description: string }

type EvidenceColumns = { evidenceModuleKey: string | null; evidenceDescription: string | null }

function validText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value === value.trim() &&
    value.length > 0 &&
    !value.includes('\0') &&
    [...value].length <= maxLength
  )
}

export function normalizeEvidenceSource(value: unknown): EvidenceSourceInput | null {
  if (value === null) return null
  if (
    !value ||
    typeof value !== 'object' ||
    Array.isArray(value) ||
    Object.keys(value).some(key => key !== 'moduleKey' && key !== 'description')
  )
    throw new BadRequestException('Nguồn tham chiếu phải gồm phân hệ và mô tả')

  const input = value as { moduleKey?: unknown; description?: unknown }
  const module = evidenceModules.find(item => item.moduleKey === input.moduleKey)
  if (!module) throw new BadRequestException('Phân hệ tham chiếu không hợp lệ')

  const description = typeof input.description === 'string' ? input.description.trim() : input.description
  if (
    !validText(description, 1000) ||
    /[<>]|\b(?:[a-z][a-z\d+.-]*:\/\/|(?:javascript|data|mailto):|www\.)/iu.test(description)
  )
    throw new BadRequestException('Nhập mô tả bằng văn bản từ 1 đến 1.000 ký tự')

  return { moduleKey: module.moduleKey, description }
}

export function evidenceColumns(value: unknown): EvidenceColumns {
  const source = normalizeEvidenceSource(value)
  return {
    evidenceModuleKey: source?.moduleKey ?? null,
    evidenceDescription: source?.description ?? null,
  }
}

export function resolveEvidenceSource(row: EvidenceColumns): EvidenceSource | null {
  const module = evidenceModules.find(item => item.moduleKey === row.evidenceModuleKey)
  return module && row.evidenceDescription !== null ? { ...module, description: row.evidenceDescription } : null
}

export function validHistoricalSource(value: unknown): value is EvidenceSource | null {
  if (value === null) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const source = value as Partial<Record<keyof EvidenceSource, unknown>>
  return (
    typeof source.moduleKey === 'string' &&
    /^[a-z][a-z0-9-]{0,39}$/.test(source.moduleKey) &&
    validText(source.module, 250) &&
    validText(source.description, 1000) &&
    typeof source.route === 'string' &&
    source.route.length <= 250 &&
    /^(?:\/[a-zA-Z0-9_-]+)+$/.test(source.route)
  )
}
