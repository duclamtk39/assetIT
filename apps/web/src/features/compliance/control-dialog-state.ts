import type { Catalogue, ControlDetail } from './types'

export type ControlDialogKind = 'view' | 'edit' | 'delete'
export type ControlDialogState = { kind: 'create' } | { kind: ControlDialogKind; record: ControlDetail }

export const controlDialogKey = (dialog: ControlDialogState) =>
  `${dialog.kind}:${dialog.kind === 'create' ? 'new' : dialog.record.id}`

export const catalogueCreationAllowed = (catalogue?: Pick<Catalogue, 'permissions'>) =>
  catalogue?.permissions?.canCreate === true

export function createControlDialogLoader(
  getDetail: (id: string) => Promise<ControlDetail>,
  onOpen: (dialog: ControlDialogState) => void,
  onError: (error: unknown) => void,
) {
  let sequence = 0
  return {
    async open(kind: ControlDialogKind, id: string) {
      const request = ++sequence
      try {
        const record = await getDetail(id)
        if (request === sequence) onOpen({ kind, record })
      } catch (error) {
        if (request === sequence) onError(error)
      }
    },
    close() {
      ++sequence
    },
  }
}
