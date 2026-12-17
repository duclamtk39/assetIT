import 'reflect-metadata'
import assert from 'node:assert/strict'
import test from 'node:test'
import { BadRequestException, ValidationPipe } from '@nestjs/common'
import { UpdateDocumentDto } from '../src/modules/compliance/compliance.dto'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
const actor = { id: 'f2c3104d-f968-4fd3-91d7-e26889277c79', role: 'ADMIN' }
const fields = ['issuedAt', 'effectiveFrom', 'nextReviewAt'] as const

// A database boundary double keeps this parser regression independent of PostgreSQL.
// Assertions exercise the real ValidationPipe and updateDocument, including its date helper.
function fixture() {
  const dates: Record<(typeof fields)[number], Date | null> = {
    issuedAt: new Date('2028-01-01'),
    effectiveFrom: new Date('2028-01-01'),
    nextReviewAt: new Date('2028-12-31'),
  }
  const record = {
    id: '543f90f8-c69a-4ccd-9a90-7c9f13d903dc',
    documentCode: 'QA-DATE',
    title: 'Original title',
    status: 'DRAFT',
    supersededBy: null,
    controls: [{ controlCode: 'A.5.1' }],
    files: [],
    ...dates,
  }
  let writes = 0
  const snapshot = () => structuredClone(record)
  const transaction = {
    $queryRaw: async () => [],
    complianceControl: {
      findMany: async () => [
        {
          id: '1f1d76d4-1731-424f-a871-c88321c2a46c',
          code: 'A.5.1',
          theme: 'ORGANIZATIONAL',
          title: 'Policies for information security',
          titleVi: 'Chính sách an toàn thông tin',
          sortOrder: 0,
          revision: 1,
        },
      ],
    },
    complianceDocument: {
      findUnique: async () => snapshot(),
      findUniqueOrThrow: async () => snapshot(),
      update: async ({ data }: { data: Record<string, unknown> }) => {
        writes += 1
        Object.assign(record, Object.fromEntries(Object.entries(data).filter(([, value]) => value !== undefined)))
        return snapshot()
      },
    },
    auditLog: { create: async () => ({}) },
  }
  const db = {
    complianceDocument: transaction.complianceDocument,
    $transaction: async <T>(callback: (tx: typeof transaction) => Promise<T>) => callback(transaction),
  }
  return {
    service: new ComplianceService(db as never, new DocumentStorage()),
    snapshot,
    writes: () => writes,
  }
}

for (const field of fields) {
  for (const value of ['2026-W49-5', '2026-338']) {
    test(`PATCH service từ chối ${field} ISO không tương thích Date: ${value}`, async () => {
      const { service, snapshot, writes } = fixture()
      const before = snapshot()
      const body = await pipe.transform({ [field]: value }, { type: 'body', metatype: UpdateDocumentDto })
      // ISO validation accepts these forms, but JavaScript cannot parse them for Prisma.
      assert.equal(body[field], value)
      assert.equal(Number.isFinite(new Date(value).getTime()), false)
      await assert.rejects(service.updateDocument(before.id, body, actor), error => {
        assert.ok(error instanceof BadRequestException)
        assert.equal(error.getStatus(), 400)
        return true
      })
      assert.equal(writes(), 0)
      assert.deepEqual(snapshot(), before)
    })
  }
  for (const value of ['2028-02-29', null, undefined]) {
    test(`PATCH service giữ hợp đồng ${field} = ${String(value)}`, async () => {
      const { service, snapshot } = fixture()
      const before = snapshot()
      const payload = value === undefined ? { title: 'Updated title' } : { [field]: value }
      const body = await pipe.transform(payload, { type: 'body', metatype: UpdateDocumentDto })
      const updated = await service.updateDocument(before.id, body, actor)
      for (const dateField of fields) {
        const expected =
          dateField === field && value !== undefined ? (value === null ? null : new Date(value)) : before[dateField]
        assert.deepEqual(updated[dateField], expected)
      }
      assert.deepEqual(updated.controls, before.controls)
      assert.deepEqual(
        updated.controlMetadata.map(control => control.code),
        ['A.5.1'],
      )
      assert.deepEqual(updated.files, before.files)
    })
  }
}
