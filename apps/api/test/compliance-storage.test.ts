import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { DocumentStorage } from '../src/modules/compliance/document-storage'

test('storage cleanup bỏ qua ENOENT nhưng chuyển lỗi I/O khác để service ghi log sau commit', async () => {
  const previous = process.env.STORAGE_PATH
  const root = await mkdtemp(join(tmpdir(), 'assetflow-compliance-storage-'))
  try {
    process.env.STORAGE_PATH = root
    const storage = new DocumentStorage()
    await storage.remove('missing.txt')
    await mkdir(join(root, 'directory'))
    await assert.rejects(storage.remove('directory'), { code: 'EISDIR' })
  } finally {
    if (previous === undefined) delete process.env.STORAGE_PATH
    else process.env.STORAGE_PATH = previous
    assert.ok(root.startsWith(join(tmpdir(), 'assetflow-compliance-storage-')))
    await rm(root, { recursive: true, force: true })
  }
})
