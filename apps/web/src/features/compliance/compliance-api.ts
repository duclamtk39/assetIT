import { env } from '../../config/env'
import { api } from '../../services/api-client'
import { createComplianceDemo } from './compliance-demo'
import { riskDemoStore } from '../risks/risk-demo-store'

const demo = env.demoMode
  ? createComplianceDemo({
      admin: false,
      complianceAccess: false,
      getRiskReferenceCount: code => riskDemoStore.countControlReferences(code),
    })
  : undefined

export function setComplianceDemoActor(actor: { role?: string; complianceAccess?: boolean } | null): void {
  demo?.setActor({ admin: actor?.role === 'Admin', complianceAccess: actor?.complianceAccess === true })
}

export const complianceApi = {
  get: <T>(path: string, signal?: AbortSignal): Promise<T> => (demo ? demo.get<T>(path) : api.get<T>(path, signal)),
  post: <T>(path: string, body?: unknown): Promise<T> => (demo ? demo.post<T>(path, body) : api.post<T>(path, body)),
  patch: <T>(path: string, body?: unknown): Promise<T> => (demo ? demo.patch<T>(path, body) : api.patch<T>(path, body)),
  put: <T>(path: string): Promise<T> => (demo ? demo.put<T>(path) : api.put<T>(path, {})),
  delete: <T>(path: string): Promise<T> => (demo ? demo.delete<T>(path) : api.delete<T>(path)),
  upload: <T>(path: string, file: File): Promise<T> => (demo ? demo.upload<T>(path, file) : api.upload<T>(path, file)),
  fileUrl: (id: string) => (demo ? demo.fileUrl(id) : `${env.apiBaseUrl}/compliance/files/${id}/download`),
}
