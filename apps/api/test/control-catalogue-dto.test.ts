import 'reflect-metadata'
import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ParseUUIDPipe, ValidationPipe } from '@nestjs/common'
import * as dtos from '../src/modules/compliance/compliance.dto'

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const payload = { code: 'CTRL-1', theme: 'TECHNOLOGICAL', title: 'Control', titleVi: 'Kiểm soát' }
const transform = (name: string, input: unknown, type: 'body' | 'query' = 'body') => {
  const metatype = (dtos as Record<string, any>)[name]
  assert.equal(typeof metatype, 'function', `${name} must validate catalogue requests`)
  return pipe.transform(input, { type, metatype })
}
const invalid = async (name: string, input: unknown, type: 'body' | 'query' = 'body') =>
  assert.rejects(() => transform(name, input, type), BadRequestException)

test('control CREATE canonicalizes ASCII code and trims Unicode titles', async () => {
  const dto = await transform('CreateControlDto', {
    ...payload,
    code: ' ctrl-a.1 ',
    title: ' 😀 '.repeat(1),
    titleVi: '  Tiếng Việt  ',
  })
  assert.equal(dto.code, 'CTRL-A.1')
  assert.equal(dto.title, '😀')
  assert.equal(dto.titleVi, 'Tiếng Việt')
  await transform('CreateControlDto', { ...payload, code: 'A'.repeat(80), title: '😀'.repeat(250) })
  for (const code of ['', ' ', 'A'.repeat(81), 'A B', '-A', 'ß', 'ı', 'A/1', 'A\0'])
    await invalid('CreateControlDto', { ...payload, code })
})

for (const name of ['CreateControlDto', 'UpdateControlDto']) {
  for (const field of ['theme', 'title', 'titleVi']) {
    test(`${name} rejects invalid required ${field}`, async () => {
      const base = name === 'CreateControlDto' ? payload : { expectedRevision: 1 }
      for (const value of [null, '', '  ', 42, [], {}]) await invalid(name, { ...base, [field]: value })
      if (field !== 'theme') {
        await invalid(name, { ...base, [field]: '😀'.repeat(251) })
        await invalid(name, { ...base, [field]: 'Null\0byte' })
      } else await invalid(name, { ...base, theme: 'OTHER' })
    })
  }
}

test('control PATCH preserves omitted and own undefined mutable fields', async () => {
  const dto = await transform('UpdateControlDto', {
    expectedRevision: 7,
    title: undefined,
    titleVi: undefined,
    theme: undefined,
  })
  assert.equal(dto.title, undefined)
  assert.equal(dto.titleVi, undefined)
  assert.equal(dto.theme, undefined)
  assert.equal(dto.expectedRevision, 7)
  await transform('UpdateControlDto', { expectedRevision: 1, titleVi: '😀'.repeat(250) })
})

test('control payload whitelist rejects immutable and audit fields', async () => {
  for (const field of ['id', 'code', 'sortOrder', 'revision', 'createdAt', 'updatedAt', 'createdBy'])
    await invalid('UpdateControlDto', { expectedRevision: 1, [field]: 'unexpected' })
  for (const field of ['id', 'sortOrder', 'revision', 'createdAt', 'updatedAt'])
    await invalid('CreateControlDto', { ...payload, [field]: 'unexpected' })
  for (const field of ['code', 'theme', 'title', 'titleVi']) {
    const missing = { ...payload } as Record<string, unknown>
    delete missing[field]
    await invalid('CreateControlDto', missing)
  }
})

test('control expectedRevision is required positive integer; DELETE converts only decimal query strings', async () => {
  for (const value of [undefined, null, 0, -1, 1.5, '1', '', true, {}, []])
    await invalid('UpdateControlDto', { expectedRevision: value })
  for (const value of [undefined, null, '', '0', '-1', '1.1', '1e2', ' 1 ', '0x10', 'Infinity', true, [], {}])
    await invalid('DeleteControlQuery', { expectedRevision: value }, 'query')
  const query = await transform('DeleteControlQuery', { expectedRevision: '7' }, 'query')
  assert.equal(query.expectedRevision, 7)
  await invalid('DeleteControlQuery', { expectedRevision: '7', extra: 1 }, 'query')
})

test('document DTOs accept dynamic codes up to 80 characters and at most 1000 links', async () => {
  const base = {
    documentCode: 'DOC',
    title: 'Document',
    type: 'POLICY',
    version: '1',
    ownerId: 'c2bc450b-e527-4e97-9fc5-461177c3d9fa',
  }
  const controlCodes = Array.from({ length: 1000 }, (_, index) => (index === 999 ? 'C'.repeat(80) : `CUSTOM-${index}`))
  await transform('CreateDocumentDto', { ...base, controlCodes })
  await transform('UpdateDocumentDto', { controlCodes, expectedControlLinksRevision: 1 })
  await transform('ListDocumentsQuery', { controlCode: 'C'.repeat(80) }, 'query')
  for (const name of ['CreateDocumentDto', 'UpdateDocumentDto']) {
    const payload = name === 'CreateDocumentDto' ? base : { expectedControlLinksRevision: 1 }
    await invalid(name, { ...payload, controlCodes: [...controlCodes, 'ONE-TOO-MANY'] })
    for (const code of ['C'.repeat(81), 'A B', 'ß', '-A', '']) await invalid(name, { ...payload, controlCodes: [code] })
  }
})

test('control detail route UUID follows existing ParseUUIDPipe convention', async () => {
  const uuid = new ParseUUIDPipe()
  await assert.rejects(uuid.transform('A.5.1', { type: 'param' }), BadRequestException)
  assert.equal(
    await uuid.transform('c2bc450b-e527-4e97-9fc5-461177c3d9fa', { type: 'param' }),
    'c2bc450b-e527-4e97-9fc5-461177c3d9fa',
  )
})
