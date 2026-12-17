import 'reflect-metadata'
import assert from 'node:assert/strict'
import test from 'node:test'
import { plainToInstance } from 'class-transformer'
import { validate } from 'class-validator'
import { BadRequestException, ValidationPipe } from '@nestjs/common'
import {
  CreateDocumentDto,
  CreateSoaVersionDto,
  IssueDocumentDto,
  IssueSoaDto,
  UpdateDocumentDto,
  UpdateSoaEntryDto,
  UpdateSoaVersionDto,
  WithdrawDocumentDto,
} from '../src/modules/compliance/compliance.dto'

for (const field of ['version', 'scope']) {
  for (const value of [null, '', '   ']) {
    test(`SoA PATCH từ chối ${field} = ${JSON.stringify(value)}`, async () => {
      assert.equal(typeof UpdateSoaVersionDto, 'function', 'SoA PATCH cần DTO riêng')
      const errors = await validate(plainToInstance(UpdateSoaVersionDto, { [field]: value }))
      assert.ok(errors.some(error => error.property === field))
    })
  }
}

test('SoA PATCH giữ trường omitted, cho xóa note và giới hạn version 20 ký tự', async () => {
  assert.equal(typeof UpdateSoaVersionDto, 'function', 'SoA PATCH cần DTO riêng')
  const dto = plainToInstance(UpdateSoaVersionDto, { note: null })
  assert.deepEqual(await validate(dto), [])
  assert.equal(dto.note, null)
  assert.equal(dto.version, undefined)
  assert.equal(dto.scope, undefined)
  assert.ok((await validate(plainToInstance(UpdateSoaVersionDto, { version: 'x'.repeat(21) }))).length)
})

test('document PATCH cho null-clear metadata tùy chọn và giữ mảng omitted', async () => {
  const dto = plainToInstance(UpdateDocumentDto, {
    summary: null,
    departmentId: null,
    issuedAt: null,
    effectiveFrom: null,
    nextReviewAt: null,
  })
  assert.deepEqual(await validate(dto), [])
  assert.equal(dto.controlCodes, undefined)
})

const pipe = new ValidationPipe({ whitelist: true, forbidNonWhitelisted: true, transform: true })
for (const field of ['issuedAt', 'effectiveFrom', 'nextReviewAt'] as const) {
  for (const value of ['2026-02-31', '2026-02-29']) {
    test(`document PATCH từ chối ngày lịch không tồn tại ${field} = ${value} qua ValidationPipe`, async () => {
      await assert.rejects(
        () => pipe.transform({ [field]: value }, { type: 'body', metatype: UpdateDocumentDto }),
        error => {
          assert.ok(error instanceof BadRequestException)
          assert.equal(error.getStatus(), 400)
          const response = error.getResponse() as { message: string[] }
          assert.ok(response.message.some(message => message.includes(field)))
          return true
        },
      )
    })
  }
  test(`document PATCH giữ ngày nhuận hợp lệ, null và omitted cho ${field} qua ValidationPipe`, async () => {
    const leap = await pipe.transform({ [field]: '2028-02-29' }, { type: 'body', metatype: UpdateDocumentDto })
    assert.equal(leap[field], '2028-02-29')
    const cleared = await pipe.transform({ [field]: null }, { type: 'body', metatype: UpdateDocumentDto })
    assert.equal(cleared[field], null)
    const omitted = await pipe.transform({}, { type: 'body', metatype: UpdateDocumentDto })
    assert.equal(omitted[field], undefined)
  })
}

test('document PATCH từ chối controlCodes null thay vì giữ nguyên âm thầm', async () => {
  const errors = await validate(plainToInstance(UpdateDocumentDto, { controlCodes: null }))
  assert.ok(errors.some(error => error.property === 'controlCodes'))
})

const document = {
  documentCode: 'ISO-01',
  title: 'Chính sách',
  type: 'POLICY',
  version: '1.0',
  ownerId: 'c2bc450b-e527-4e97-9fc5-461177c3d9fa',
}
const cases = [
  [CreateDocumentDto, document, 'documentCode'],
  [CreateDocumentDto, document, 'title'],
  [CreateDocumentDto, document, 'version'],
  [CreateSoaVersionDto, { version: '1.0', scope: 'Toàn công ty' }, 'version'],
  [CreateSoaVersionDto, { version: '1.0', scope: 'Toàn công ty' }, 'scope'],
  [UpdateDocumentDto, {}, 'title'],
  [UpdateDocumentDto, {}, 'version'],
  [UpdateSoaEntryDto, { decision: 'APPLICABLE' }, 'justification'],
  [IssueDocumentDto, { effectiveFrom: '2026-12-04' }, 'note'],
  [IssueSoaDto, { issuedAt: '2026-12-04' }, 'note'],
  [WithdrawDocumentDto, {}, 'reason'],
] as const

for (const [Dto, payload, field] of cases) {
  test(`${Dto.name}.${field} từ chối nội dung toàn khoảng trắng`, async () => {
    const input = plainToInstance(Dto as new () => object, { ...payload, [field]: '   \t\n ' })
    const errors = await validate(input)
    assert.ok(errors.some(error => error.property === field))
  })
}

for (const field of ['title', 'type', 'version', 'ownerId']) {
  test(`cập nhật tài liệu từ chối null cho trường bắt buộc ${field}`, async () => {
    const errors = await validate(plainToInstance(UpdateDocumentDto, { [field]: null }))
    assert.ok(errors.some(error => error.property === field))
  })
}

test('quyết định SoA từ chối implementation null thay vì để lỗi cơ sở dữ liệu', async () => {
  const dto = plainToInstance(UpdateSoaEntryDto, {
    decision: 'APPLICABLE',
    justification: 'Áp dụng trong phạm vi',
    implementation: null,
  })
  const errors = await validate(dto)
  assert.ok(errors.some(error => error.property === 'implementation'))
})

test('metadata được cắt khoảng trắng trước khi kiểm tra độ dài và lưu', async () => {
  const dto = plainToInstance(CreateDocumentDto, {
    ...document,
    documentCode: '  ISO-01  ',
    title: '  Chính sách  ',
    version: '  1.0  ',
  })
  assert.deepEqual(await validate(dto), [])
  assert.equal(dto.documentCode, 'ISO-01')
  assert.equal(dto.title, 'Chính sách')
  assert.equal(dto.version, '1.0')
})
