import assert from 'node:assert/strict'
import test from 'node:test'
import {
  catalogueCreationAllowed,
  controlDialogKey,
  createControlDialogLoader,
} from '../src/features/compliance/control-dialog-state'
import type { ControlDetail } from '../src/features/compliance/types'

const record = (id: string, titleVi = id) => ({ id, titleVi }) as ControlDetail
const deferred = <T>() => {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => {
    resolve = yes
    reject = no
  })
  return { promise, resolve, reject }
}

test('edit and delete load fresh detail by UUID before opening a dialog', async () => {
  const next = deferred<ControlDetail>()
  const calls: string[] = []
  const dialogs: unknown[] = []
  const loader = createControlDialogLoader(
    async id => {
      calls.push(id)
      return next.promise
    },
    dialog => dialogs.push(dialog),
    assert.fail,
  )
  const opening = loader.open('edit', 'uuid-a')
  assert.deepEqual(calls, ['uuid-a'])
  assert.deepEqual(dialogs, [])
  const fresh = record('uuid-a', 'Tên vừa đổi ở tab khác')
  next.resolve(fresh)
  await opening
  assert.deepEqual(dialogs, [{ kind: 'edit', record: fresh }])
  await loader.open('delete', 'uuid-a')
  assert.deepEqual(calls, ['uuid-a', 'uuid-a'])
  assert.deepEqual(dialogs[1], { kind: 'delete', record: fresh })
})

test('late detail and failure never replace the newest dialog', async () => {
  const old = deferred<ControlDetail>()
  const current = deferred<ControlDetail>()
  const dialogs: unknown[] = []
  const errors: unknown[] = []
  const loader = createControlDialogLoader(
    id => (id === 'old' ? old.promise : current.promise),
    dialog => dialogs.push(dialog),
    error => errors.push(error),
  )
  const first = loader.open('view', 'old')
  const second = loader.open('delete', 'new')
  current.resolve(record('new'))
  await second
  old.reject(new Error('old request failed'))
  await first
  assert.deepEqual(dialogs, [{ kind: 'delete', record: record('new') }])
  assert.deepEqual(errors, [])
})

test('closing invalidates pending detail so it cannot reopen the dialog', async () => {
  const pending = deferred<ControlDetail>()
  const dialogs: unknown[] = []
  const loader = createControlDialogLoader(
    () => pending.promise,
    dialog => dialogs.push(dialog),
    assert.fail,
  )
  const opening = loader.open('edit', 'uuid-a')
  loader.close()
  pending.resolve(record('uuid-a'))
  await opening
  assert.deepEqual(dialogs, [])
})

test('dialog identity includes both action kind and UUID', () => {
  assert.equal(controlDialogKey({ kind: 'create' }), 'create:new')
  assert.equal(controlDialogKey({ kind: 'edit', record: record('one') }), 'edit:one')
  assert.notEqual(
    controlDialogKey({ kind: 'view', record: record('one') }),
    controlDialogKey({ kind: 'edit', record: record('one') }),
  )
  assert.notEqual(
    controlDialogKey({ kind: 'edit', record: record('one') }),
    controlDialogKey({ kind: 'edit', record: record('two') }),
  )
})

test('creation permission comes only from the catalogue collection', () => {
  assert.equal(catalogueCreationAllowed(undefined), false)
  assert.equal(catalogueCreationAllowed({}), false)
  assert.equal(catalogueCreationAllowed({ permissions: { canCreate: false } }), false)
  assert.equal(catalogueCreationAllowed({ permissions: { canCreate: true } }), true)
})
