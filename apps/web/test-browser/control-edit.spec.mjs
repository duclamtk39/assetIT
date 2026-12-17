/* global process, window, document, URL */
import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'

// Run against the isolated demo harness, never a production API.
const { chromium } = await import(process.env.PLAYWRIGHT_MODULE || 'playwright')
const baseUrl = process.env.CONTROL_EDIT_QA_URL || 'http://127.0.0.1:5193'
assert.ok(['127.0.0.1', 'localhost'].includes(new URL(baseUrl).hostname))
let browser
before(async () => {
  browser = await chromium.launch({ headless: true })
})
after(async () => {
  await browser?.close()
})

async function scenario(run) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 1000 } })
  const page = await context.newPage()
  page.setDefaultTimeout(5000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  try {
    await page.goto(baseUrl + '/test-browser/evidence.html')
    await page.getByRole('button', { name: 'Sửa kiểm soát A.5.3', exact: true }).waitFor()
    await run(page)
    assert.deepEqual(errors, [])
  } catch (error) {
    error.message +=
      '\nTrạng thái trình duyệt: ' +
      (await page.evaluate(() =>
        JSON.stringify({
          url: window.location.href,
          state: window.history.state,
          dialogs: [...document.querySelectorAll('[role="dialog"]')].map(item => item.getAttribute('aria-label')),
          title: document.querySelector('h1')?.textContent,
        }),
      ))
    throw new Error(error.message, { cause: error })
  } finally {
    await context.close()
  }
}
const record = (page, code = 'A.5.3') =>
  page.evaluate(async code => {
    const catalogue = await window.qa.api.get('/compliance/controls')
    const found = catalogue.controls.find(item => item.code === code)
    return window.qa.api.get('/compliance/controls/' + found.id)
  }, code)
const open = async (page, code = 'A.5.3') => {
  await page.getByRole('button', { name: 'Sửa kiểm soát ' + code, exact: true }).click()
  const dialog = page.getByRole('dialog', { name: 'Sửa kiểm soát ' + code, exact: true })
  await dialog.getByLabel('Phân hệ tham chiếu').waitFor()
  await dialog.getByRole('heading', { name: /Tài liệu liên kết/ }).waitFor()
  return dialog
}
const doc = (page, code = 'DEMO-QT-01') =>
  page.evaluate(async code => {
    const found = await window.qa.api.get('/compliance/documents?search=' + code)
    return window.qa.api.get('/compliance/documents/' + found.data[0].id)
  }, code)
const attach = async dialog => {
  await dialog.getByRole('button', { name: 'Gắn tài liệu nháp', exact: true }).click()
  await dialog.getByLabel('Tìm tài liệu nháp').fill('DEMO-QT-01')
  await dialog.getByRole('button', { name: 'Gắn DEMO-QT-01', exact: true }).click()
  await dialog.getByRole('button', { name: 'Xem DEMO-QT-01', exact: true }).waitFor()
}
const unlink = async (page, dialog) => {
  await dialog.getByRole('button', { name: 'Gỡ DEMO-QT-01', exact: true }).click()
  const confirm = page.getByRole('dialog', { name: 'Gỡ liên kết tài liệu', exact: true })
  await confirm.getByText(/không xóa tài liệu hoặc tệp/).waitFor()
  await confirm.getByRole('button', { name: 'Gỡ liên kết', exact: true }).click()
  await confirm.waitFor({ state: 'hidden' })
}

test('Admin lưu thông tin và nguồn cùng revision; no-op, bỏ nguồn và hủy đúng dữ liệu', () =>
  scenario(async page => {
    const before = await record(page)
    const dialog = await open(page)
    assert.equal(await page.getByRole('button', { name: 'Quản lý bằng chứng', exact: true }).count(), 0)
    await dialog.getByLabel('Tên tiếng Việt').fill('Kiểm soát QA tích hợp')
    await dialog.getByLabel('Phân hệ tham chiếu').selectOption('assets')
    await dialog.getByLabel('Mô tả nguồn').fill('Tra cứu hồ sơ kiểm kê')
    await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    const saved = await record(page)
    assert.equal(saved.titleVi, 'Kiểm soát QA tích hợp')
    assert.equal(saved.evidenceSource.moduleKey, 'assets')
    assert.equal(saved.evidenceSource.description, 'Tra cứu hồ sơ kiểm kê')
    assert.equal(saved.revision, before.revision + 1)
    const again = await open(page)
    await again.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
    await again.waitFor({ state: 'hidden' })
    assert.equal((await record(page)).revision, saved.revision)
    const clearing = await open(page)
    await clearing.getByLabel('Phân hệ tham chiếu').selectOption('')
    await clearing.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
    await clearing.waitFor({ state: 'hidden' })
    const cleared = await record(page)
    assert.equal(cleared.evidenceSource, null)
    assert.equal(cleared.revision, saved.revision + 1)
    const cancel = await open(page)
    await cancel.getByLabel('Tên tiếng Việt').fill('Không được lưu')
    await cancel.getByLabel('Phân hệ tham chiếu').selectOption('audit')
    await cancel.getByLabel('Mô tả nguồn').fill('Nguồn đang nhập')
    await cancel.getByRole('button', { name: 'Hủy', exact: true }).click()
    assert.deepEqual(await record(page), cleared)
  }))

test('ISO vào Sửa để gắn/gỡ DRAFT, giữ tệp và liên kết khác; tài liệu đã chốt chỉ xem', () =>
  scenario(async page => {
    await page.getByRole('button', { name: 'ISO QA', exact: true }).click()
    const dialog = await open(page, 'A.5.2')
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').isDisabled(), true)
    assert.equal(await dialog.getByLabel('Phân hệ tham chiếu').isDisabled(), true)
    assert.equal(await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).isDisabled(), true)
    const before = await doc(page)
    await attach(dialog)
    assert.equal(
      (await doc(page)).controls.some(link => link.controlCode === 'A.5.2'),
      true,
    )
    await unlink(page, dialog)
    const after = await doc(page)
    assert.deepEqual(after.files, before.files)
    assert.equal(
      after.controls.some(link => link.controlCode === 'A.5.1'),
      true,
    )
    assert.equal(
      after.controls.some(link => link.controlCode === 'A.5.2'),
      false,
    )
    await dialog.getByRole('button', { name: 'Đóng form kiểm soát' }).click()
    const issued = await open(page, 'A.5.1')
    await issued.getByRole('button', { name: 'Xem DEMO-CS-01', exact: true }).waitFor()
    assert.equal(await issued.getByRole('button', { name: 'Sửa DEMO-CS-01', exact: true }).count(), 0)
    assert.equal(await issued.getByRole('button', { name: 'Gỡ DEMO-CS-01', exact: true }).count(), 0)
  }))

test('Gắn/gỡ và Enter trong picker giữ input nguồn/thông tin, không gửi form kiểm soát', () =>
  scenario(async page => {
    const before = await record(page, 'A.5.2')
    const dialog = await open(page, 'A.5.2')
    await dialog.getByLabel('Tên tiếng Việt').fill('Tên chưa lưu')
    await dialog.getByLabel('Phân hệ tham chiếu').selectOption('barcode')
    await dialog.getByLabel('Mô tả nguồn').fill('Nguồn chưa lưu')
    await dialog.getByRole('button', { name: 'Gắn tài liệu nháp', exact: true }).click()
    await dialog.getByLabel('Tìm tài liệu nháp').fill('DEMO-QT-01')
    await dialog.getByLabel('Tìm tài liệu nháp').press('Enter')
    await dialog.getByRole('button', { name: 'Gắn DEMO-QT-01', exact: true }).click()
    await dialog.getByRole('button', { name: 'Xem DEMO-QT-01', exact: true }).waitFor()
    await unlink(page, dialog)
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), 'Tên chưa lưu')
    assert.equal(await dialog.getByLabel('Phân hệ tham chiếu').inputValue(), 'barcode')
    assert.equal(await dialog.getByLabel('Mô tả nguồn').inputValue(), 'Nguồn chưa lưu')
    const current = await record(page, 'A.5.2')
    assert.equal(current.titleVi, before.titleVi)
    assert.equal(current.revision, before.revision)
    assert.deepEqual(current.evidenceSource, before.evidenceSource)
  }))

test('409 giữ cả hai phần nhập, khóa lưu đến khi chủ động tải lại', () =>
  scenario(async page => {
    const before = await record(page)
    const dialog = await open(page)
    await dialog.getByLabel('Tên tiếng Việt').fill('Tên đang nhập')
    await dialog.getByLabel('Phân hệ tham chiếu').selectOption('assets')
    await dialog.getByLabel('Mô tả nguồn').fill('Nguồn đang nhập')
    await page.evaluate(
      async before =>
        window.qa.api.patch('/compliance/controls/' + before.id, {
          expectedRevision: before.revision,
          titleVi: 'Tên từ người khác',
          evidenceSource: { moduleKey: 'audit', description: 'Nguồn từ người khác' },
        }),
      before,
    )
    await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
    await dialog
      .getByRole('alert')
      .filter({ hasText: /Revision/ })
      .waitFor()
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), 'Tên đang nhập')
    assert.equal(await dialog.getByLabel('Mô tả nguồn').inputValue(), 'Nguồn đang nhập')
    assert.equal(await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).isDisabled(), true)
    assert.equal((await record(page)).titleVi, 'Tên từ người khác')
    await dialog.getByRole('button', { name: 'Tải lại kiểm soát', exact: true }).click()
    const fresh = page.getByRole('dialog', { name: 'Sửa kiểm soát A.5.3', exact: true })
    await page.waitForFunction(() => document.querySelector('textarea')?.value === 'Nguồn từ người khác')
    assert.equal(await fresh.getByLabel('Tên tiếng Việt').inputValue(), 'Tên từ người khác')
    assert.equal(await fresh.getByLabel('Phân hệ tham chiếu').inputValue(), 'audit')
    await fresh.getByLabel('Mô tả nguồn').fill('Nguồn đã đối chiếu')
    await fresh.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
    await fresh.waitFor({ state: 'hidden' })
    assert.equal((await record(page)).revision, before.revision + 2)
  }))

test('Deep link, quay từ tài liệu và back/forward mở cùng hộp Sửa đúng kiểm soát', () =>
  scenario(async page => {
    const control = await record(page, 'A.5.1')
    await page.evaluate(id => window.qa.navigate('/compliance/controls?control=' + id), control.id)
    const dialog = page.getByRole('dialog', { name: 'Sửa kiểm soát A.5.1', exact: true })
    await dialog.getByRole('button', { name: 'Xem DEMO-QT-01', exact: true }).click()
    await page.getByRole('button', { name: 'Quay lại kiểm soát', exact: true }).last().click()
    await dialog.getByLabel('Phân hệ tham chiếu').waitFor()
    await dialog.getByRole('button', { name: 'Đóng form kiểm soát', exact: true }).click()
    await dialog.waitFor({ state: 'hidden' })
    assert.equal(new URL(page.url()).search, '')
    await page.goBack()
    await dialog.getByLabel('Phân hệ tham chiếu').waitFor()
    await page.goForward()
    await dialog.waitFor({ state: 'hidden' })
  }))

test('Catalogue chỉ đọc vẫn mở tài liệu; không gửi thay đổi thông tin hoặc nguồn', () =>
  scenario(async page => {
    // Use real demo records with the read-only permission contract supplied by the server.
    await page.evaluate(() => {
      const get = window.qa.api.get.bind(window.qa.api)
      window.qa.api.get = async (...args) => {
        const value = await get(...args)
        if (/^\/compliance\/controls\/[a-f0-9-]+(?:\/evidence\?|$)/.test(args[0])) {
          if (value.permissions && 'canEditSource' in value.permissions) {
            value.permissions.canEditSource = false
            value.permissions.editSourceReason = 'Catalogue đang chỉ đọc.'
          } else if (value.permissions) {
            value.permissions.canEdit = false
            value.permissions.editReason = 'Catalogue đang chỉ đọc.'
          }
        }
        return value
      }
    })
    const before = await record(page, 'A.5.2')
    const dialog = await open(page, 'A.5.2')
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').isDisabled(), true)
    assert.equal(await dialog.getByLabel('Phân hệ tham chiếu').isDisabled(), true)
    assert.equal(await dialog.getByRole('button', { name: 'Lưu thay đổi', exact: true }).isDisabled(), true)
    await attach(dialog)
    await unlink(page, dialog)
    const current = await record(page, 'A.5.2')
    assert.equal(current.revision, before.revision)
    assert.deepEqual(current.evidenceSource, before.evidenceSource)
  }))

test('Hủy tải A rồi mở B: phản hồi GET A đến muộn không thay hộp B', () =>
  scenario(async page => {
    const a = await record(page, 'A.5.3')
    const b = await record(page, 'A.5.2')
    await page.evaluate(id => {
      const get = window.qa.api.get.bind(window.qa.api)
      window.controlEditTest = {}
      window.qa.api.get = async (...args) => {
        const value = await get(...args)
        if (args[0] === '/compliance/controls/' + id) {
          await new Promise(resolve => {
            window.controlEditTest.release = resolve
            window.controlEditTest.started = true
          })
          window.controlEditTest.finished = true
        }
        return value
      }
    }, a.id)
    await page.getByRole('button', { name: 'Sửa kiểm soát A.5.3', exact: true }).click()
    await page.waitForFunction(() => window.controlEditTest.started)
    await page.getByRole('button', { name: 'Hủy mở kiểm soát', exact: true }).click()
    const dialog = await open(page, 'A.5.2')
    await page.evaluate(() => window.controlEditTest.release())
    await page.waitForFunction(() => window.controlEditTest.finished)
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), b.titleVi)
    assert.equal(await page.getByRole('dialog', { name: 'Sửa kiểm soát A.5.3', exact: true }).count(), 0)
  }))

for (const sameTask of [false, true])
  test(
    sameTask
      ? 'Điều hướng B và phản hồi PATCH A trong cùng lượt không đóng B'
      : 'PATCH A trả chậm sau khi chuyển sang B không đóng hoặc đặt lại input B',
    () =>
      scenario(async page => {
        const a = await record(page, 'A.5.3')
        const b = await record(page, 'A.5.2')
        await page.evaluate(id => {
          const patch = window.qa.api.patch.bind(window.qa.api)
          window.controlEditTest = {}
          window.qa.api.patch = async (...args) => {
            const value = await patch(...args)
            if (args[0] === '/compliance/controls/' + id) {
              await new Promise(resolve => {
                window.controlEditTest.release = resolve
                window.controlEditTest.started = true
              })
              window.controlEditTest.finished = true
            }
            return value
          }
        }, a.id)
        const first = await open(page)
        await first.getByLabel('Tên tiếng Việt').fill('Tên A lưu chậm')
        await first.getByRole('button', { name: 'Lưu thay đổi', exact: true }).click()
        await page.waitForFunction(() => window.controlEditTest.started)
        await page.evaluate(
          ({ id, sameTask }) => {
            window.qa.navigate('/compliance/controls?control=' + id)
            if (sameTask) window.controlEditTest.release()
          },
          { id: b.id, sameTask },
        )
        const dialog = page.getByRole('dialog', { name: 'Sửa kiểm soát A.5.2', exact: true })
        await dialog.getByRole('heading', { name: /Tài liệu liên kết/ }).waitFor()
        if (!sameTask) {
          await dialog.getByLabel('Tên tiếng Việt').fill('Tên B chưa lưu')
          await page.evaluate(() => window.controlEditTest.release())
        }
        await page.waitForFunction(() => window.controlEditTest.finished)
        assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), sameTask ? b.titleVi : 'Tên B chưa lưu')
        assert.equal((await record(page)).titleVi, 'Tên A lưu chậm')
        assert.equal((await record(page, 'A.5.2')).titleVi, b.titleVi)
      }),
  )

test('Nhắc bỏ thay đổi chưa lưu trước khi mở, sửa hoặc tạo tài liệu', () =>
  scenario(async page => {
    const before = await record(page, 'A.5.1')
    const dialog = await open(page, 'A.5.1')
    await dialog.getByLabel('Tên tiếng Việt').fill('Tên chưa lưu khi mở tài liệu')
    await dialog.getByLabel('Phân hệ tham chiếu').selectOption('assets')
    await dialog.getByLabel('Mô tả nguồn').fill('Nguồn chưa lưu khi mở tài liệu')
    const prompts = []
    for (const name of ['Tạo tài liệu mới', 'Xem DEMO-QT-01', 'Sửa DEMO-QT-01']) {
      page.once('dialog', async prompt => {
        prompts.push(prompt.message())
        await prompt.dismiss()
      })
      await dialog.getByRole('button', { name, exact: true }).click()
      assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), 'Tên chưa lưu khi mở tài liệu')
      assert.equal(await dialog.getByLabel('Mô tả nguồn').inputValue(), 'Nguồn chưa lưu khi mở tài liệu')
    }
    assert.equal(prompts.length, 3)
    assert.ok(prompts.every(text => /chưa được lưu/.test(text)))
    page.once('dialog', async prompt => {
      await prompt.accept()
    })
    await dialog.getByRole('button', { name: 'Tạo tài liệu mới', exact: true }).click()
    await page.getByRole('button', { name: 'Quay lại kiểm soát', exact: true }).last().click()
    await dialog.getByRole('heading', { name: /Tài liệu liên kết/ }).waitFor()
    assert.equal(await dialog.getByLabel('Tên tiếng Việt').inputValue(), before.titleVi)
    assert.equal((await record(page, 'A.5.1')).revision, before.revision)
  }))
