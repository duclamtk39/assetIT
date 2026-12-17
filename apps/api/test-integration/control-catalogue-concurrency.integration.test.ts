import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { setImmediate } from 'node:timers/promises'
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { ControlCatalogueService } from '../src/modules/compliance/control-catalogue.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import {
  captureCatalogueSnapshot,
  parseCatalogueSnapshot,
  readCatalogue,
} from '../src/modules/compliance/control-catalogue'
import { RisksService } from '../src/modules/risks/risks.service'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

// Removing a consumer gate, moving a CRUD read before its gate, or moving audit
// outside the transaction breaks these invariants. Barriers pause real PostgreSQL
// transactions after their catalogue gate; pg_locks proves the contender waits.
requireDatabase()
let fixtures: Fixtures
before(async () => {
  await db.$connect()
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
})
after(async () => {
  await db.$disconnect()
})
const actor = () => fixtures.adminActor
const services = (client = db) => ({
  catalogue: new ControlCatalogueService(client as never),
  compliance: new ComplianceService(client as never, new DocumentStorage()),
  risks: new RisksService(client as never),
})
const normal = services()
const code = 'A.5.1'
const payload = {
  code: 'RACE-CUSTOM',
  theme: 'TECHNOLOGICAL',
  title: 'Race control',
  titleVi: 'Kiểm soát tranh chấp',
} as const
const deferred = () => {
  let resolve!: () => void
  const promise = new Promise<void>(done => {
    resolve = done
  })
  return { promise, resolve }
}
const observe = <T>(promise: Promise<T>) => {
  const state = { done: false }
  const result = promise.then(
    value => {
      state.done = true
      return { status: 'fulfilled' as const, value }
    },
    reason => {
      state.done = true
      return { status: 'rejected' as const, reason }
    },
  )
  return { state, result }
}
type Outcome = Awaited<ReturnType<typeof observe>>['result'] extends Promise<infer T> ? T : never
function fulfilled(result: Outcome) {
  assert.equal(result.status, 'fulfilled', result.status === 'rejected' ? String(result.reason) : undefined)
  if (result.status !== 'fulfilled') throw result.reason
  return result.value as any
}
function rejected(
  result: Outcome,
  type: typeof ConflictException | typeof BadRequestException | typeof NotFoundException,
) {
  assert.equal(result.status, 'rejected')
  if (result.status !== 'rejected') assert.fail('Expected business rejection')
  assert.ok(result.reason instanceof type, String(result.reason))
}
async function deadline(promise: Promise<unknown>, label: string) {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      promise,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error(label)), 2000)
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}
function instrument(options: {
  gate?: { mode: 'shared' | 'exclusive'; acquired: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
  failAudit?: string
  documentRow?: { acquired: ReturnType<typeof deferred>; release: ReturnType<typeof deferred> }
}) {
  let rowHeld = false
  return new Proxy(db, {
    get(target, key) {
      if (key === '$transaction')
        return (callback: any, ...transactionOptions: any[]) =>
          target.$transaction(
            async tx => {
              const wrapped = new Proxy(tx, {
                get(transaction, field) {
                  if (field === '$queryRaw' && (options.gate || options.documentRow))
                    return async (...args: any[]) => {
                      const query = Array.isArray(args[0]) ? args[0].join('') : args[0]?.sql || ''
                      const value = await (transaction.$queryRaw as any)(...args)
                      const kind = query.includes('pg_advisory_xact_lock_shared') ? 'shared' : 'exclusive'
                      if (query.includes('27001, 20221205') && kind === options.gate?.mode) {
                        options.gate!.acquired.resolve()
                        await options.gate!.release.promise
                      }
                      if (
                        options.documentRow &&
                        !rowHeld &&
                        query.includes('compliance_documents') &&
                        query.includes('FOR UPDATE')
                      ) {
                        rowHeld = true
                        options.documentRow.acquired.resolve()
                        await options.documentRow.release.promise
                      }
                      return value
                    }
                  if (field === 'auditLog' && options.failAudit)
                    return new Proxy(transaction.auditLog, {
                      get(audit, method) {
                        if (method === 'create')
                          return async (args: any) => {
                            if (args.data.action === options.failAudit) throw new Error('CATALOGUE_AUDIT_FAILURE')
                            return audit.create(args)
                          }
                        const value = Reflect.get(audit, method)
                        return typeof value === 'function' ? value.bind(audit) : value
                      },
                    })
                  const value = Reflect.get(transaction, field)
                  return typeof value === 'function' ? value.bind(transaction) : value
                },
              })
              return callback(wrapped)
            },
            ...transactionOptions,
          )
      const value = Reflect.get(target, key)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}
async function locks() {
  return db.$queryRaw<Array<{ mode: string; granted: boolean }>>`
    SELECT mode, granted FROM pg_locks
    WHERE locktype = 'advisory' AND classid = 27001::oid AND objid = 20221205::oid AND objsubid = 2
  `
}
async function ordered(
  mode: 'shared' | 'exclusive',
  first: (service: ReturnType<typeof services>) => Promise<unknown>,
  second: () => Promise<unknown>,
  contenderMode: 'shared' | 'exclusive' = mode === 'shared' ? 'exclusive' : 'shared',
) {
  const acquired = deferred()
  const release = deferred()
  const firstRun = observe(first(services(instrument({ gate: { mode, acquired, release } }))))
  let secondRun: ReturnType<typeof observe> | undefined
  try {
    await deadline(acquired.promise, `First operation failed to acquire ${mode} catalogue gate`)
    secondRun = observe(second())
    const until = Date.now() + 2000
    for (;;) {
      const current = await locks()
      if (
        current.some(
          lock => !lock.granted && lock.mode === (contenderMode === 'exclusive' ? 'ExclusiveLock' : 'ShareLock'),
        )
      )
        break
      assert.equal(
        secondRun.state.done,
        false,
        `Contender completed without waiting at catalogue gate: ${JSON.stringify(current)}`,
      )
      if (Date.now() > until) assert.fail(`Contender did not wait at catalogue gate: ${JSON.stringify(current)}`)
      await setImmediate()
    }
  } finally {
    release.resolve()
    if (!secondRun) await firstRun.result
  }
  return Promise.all([firstRun.result, secondRun!.result])
}
async function soa(complete = false, omit?: string) {
  const row = await normal.compliance.createSoaVersion({ version: 'RACE-SOA', scope: 'All' }, actor())
  if (complete)
    await db.soaEntry.createMany({
      data: (await readCatalogue(db))
        .filter(control => control.code !== omit)
        .map(control => ({
          soaVersionId: row.id,
          controlCode: control.code,
          decision: 'APPLICABLE',
          justification: 'Race evidence',
        })),
    })
  return row
}
async function document(controlCodes: string[] = []) {
  return normal.compliance.createDocument(
    {
      documentCode: 'RACE-DOC',
      title: 'Race document',
      type: 'POLICY',
      version: '1',
      ownerId: fixtures.admin.id,
      controlCodes,
    },
    actor(),
  )
}
async function file(documentId: string) {
  await db.complianceDocumentFile.create({
    data: {
      documentId,
      uploadedBy: fixtures.admin.id,
      originalName: 'proof.pdf',
      mimeType: 'application/pdf',
      fileSize: 1,
      checksumSha256: 'a'.repeat(64),
      storagePath: 'race/proof.pdf',
    },
  })
}
async function risk() {
  const assessment = await db.riskAssessment.create({
    data: {
      assessmentNo: 'RACE',
      title: 'All',
      scope: 'All',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      startDate: new Date('2026-12-05'),
    },
  })
  return db.riskItem.create({
    data: {
      assessmentId: assessment.id,
      riskNo: 'RACE-RISK',
      title: 'Risk',
      category: 'IT',
      scenario: 'S',
      threat: 'T',
      vulnerability: 'V',
      likelihood: 1,
      impact: 1,
      inherentScore: 1,
      inherentLevel: 'LOW',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
    },
  })
}

for (const consumerFirst of [false, true]) {
  const order = consumerFirst ? 'consumer first' : 'catalogue first'
  for (const kind of [
    'soa upsert',
    'document link',
    'clone',
    'soa issue',
    'document issue',
    'risk add',
    'risk update',
  ] as const) {
    test(`delete versus ${kind}: ${order}, actual advisory waiter and serial outcome`, async () => {
      const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
      let consume: (service: ReturnType<typeof services>) => Promise<unknown>
      let soaId: string | undefined
      let documentId: string | undefined
      let riskId: string | undefined
      if (kind === 'soa upsert' || kind === 'clone' || kind === 'soa issue') {
        const parent = await soa(kind === 'soa issue', kind === 'soa issue' ? code : undefined)
        soaId = parent.id
        if (kind === 'clone')
          await normal.compliance.upsertSoaEntry(
            parent.id,
            code,
            { decision: 'APPLICABLE', justification: 'Copied decision' },
            actor(),
          )
        consume =
          kind === 'soa upsert'
            ? service =>
                service.compliance.upsertSoaEntry(
                  parent.id,
                  code,
                  { decision: 'APPLICABLE', justification: 'Serialized' },
                  actor(),
                )
            : kind === 'clone'
              ? service =>
                  service.compliance.createSoaVersion(
                    { version: 'RACE-CLONE', scope: 'Clone', cloneFromId: parent.id },
                    actor(),
                  )
              : service =>
                  service.compliance.issueSoaVersion(parent.id, { issuedAt: '2026-12-05', note: 'Race' }, actor())
      } else if (kind === 'document link' || kind === 'document issue') {
        const parent = await document(kind === 'document issue' ? [code] : [])
        documentId = parent.id
        if (kind === 'document issue') await file(parent.id)
        consume =
          kind === 'document link'
            ? service =>
                service.compliance.updateDocument(
                  parent.id,
                  { controlCodes: [code], expectedControlLinksRevision: parent.controlLinksRevision },
                  actor(),
                )
            : service =>
                service.compliance.issueDocument(parent.id, { effectiveFrom: '2026-12-05', note: 'Race' }, actor())
      } else {
        const parent = await risk()
        riskId = parent.id
        const values = {
          title: 'Independent risk title',
          framework: 'Other',
          description: 'Independent description',
          controlCode: code,
        }
        const existing =
          kind === 'risk update'
            ? await normal.risks.addControl(parent.id, { ...values, controlCode: 'FREE-BEFORE' }, actor())
            : null
        consume = existing
          ? service => service.risks.updateControl(existing.id, { controlCode: code }, actor())
          : service => service.risks.addControl(parent.id, values, actor())
      }
      const remove = (service: ReturnType<typeof services>) => service.catalogue.delete(row.id, 1, actor())
      const outcomes = consumerFirst
        ? await ordered('shared', consume!, () => remove(normal))
        : await ordered('exclusive', remove, () => consume!(normal))
      const [deleted, consumed] = consumerFirst ? [outcomes[1], outcomes[0]] : outcomes
      const alwaysReferenced = kind === 'clone' || kind === 'document issue'
      const incompleteIssue = kind === 'soa issue'
      if (alwaysReferenced || (consumerFirst && !incompleteIssue)) rejected(deleted, ConflictException)
      else assert.deepEqual(fulfilled(deleted), { deleted: true })
      if (incompleteIssue && consumerFirst) rejected(consumed, BadRequestException)
      else if (!consumerFirst && (kind === 'soa upsert' || kind === 'document link'))
        rejected(consumed, BadRequestException)
      else fulfilled(consumed)
      const retained = await db.complianceControl.findUnique({ where: { id: row.id } })
      assert.equal(!!retained, deleted.status === 'rejected')
      assert.equal(
        await db.auditLog.count({ where: { entityId: row.id, action: 'COMPLIANCE_CONTROL_DELETED' } }),
        deleted.status === 'fulfilled' ? 1 : 0,
      )
      if (kind === 'soa upsert')
        assert.equal(
          await db.soaEntry.count({ where: { soaVersionId: soaId, controlCode: code } }),
          consumerFirst ? 1 : 0,
        )
      if (kind === 'document link')
        assert.equal(
          await db.complianceDocumentControl.count({ where: { documentId, controlCode: code } }),
          consumerFirst ? 1 : 0,
        )
      if (kind === 'clone') {
        const cloned = await db.soaVersion.findUniqueOrThrow({
          where: { version: 'RACE-CLONE' },
          include: { entries: true },
        })
        assert.equal(cloned.entries.length, 1)
        assert.equal(cloned.entries[0].controlCode, code)
      }
      if (kind === 'soa issue') {
        const issued = await db.soaVersion.findUniqueOrThrow({ where: { id: soaId } })
        assert.equal(issued.status, consumerFirst ? 'DRAFT' : 'ISSUED')
        if (consumerFirst) assert.equal(issued.catalogueSnapshot, null)
        else {
          const snapshot = parseCatalogueSnapshot(issued.catalogueSnapshot)
          assert.equal(snapshot.controls.length, 92)
          assert.equal(
            snapshot.controls.some(control => control.code === code),
            false,
          )
        }
      }
      if (kind === 'document issue') {
        const issued = await db.complianceDocument.findUniqueOrThrow({ where: { id: documentId } })
        assert.equal(issued.status, 'ISSUED')
        assert.deepEqual(
          parseCatalogueSnapshot(issued.catalogueSnapshot).controls.map(control => control.code),
          [code],
        )
      }
      if (riskId) {
        const linked = await db.riskControl.findFirstOrThrow({ where: { riskId } })
        assert.equal(linked.controlCode, code)
        assert.equal(linked.title, 'Independent risk title')
        assert.equal(linked.framework, 'Other')
        assert.equal(linked.description, 'Independent description')
      }
    })
  }
  test(`create custom versus risk free text: ${order}`, async () => {
    const parent = await risk()
    const create = (service: ReturnType<typeof services>) => service.catalogue.create(payload, actor())
    const add = (service: ReturnType<typeof services>) =>
      service.risks.addControl(parent.id, { title: 'Separate risk title', controlCode: payload.code }, actor())
    const outcomes = consumerFirst
      ? await ordered('shared', add, () => create(normal))
      : await ordered('exclusive', create, () => add(normal))
    const created = fulfilled(outcomes[consumerFirst ? 1 : 0])
    fulfilled(outcomes[consumerFirst ? 0 : 1])
    assert.equal(created.references.riskControls, consumerFirst ? 1 : 0)
    assert.equal((await normal.catalogue.get(created.id, actor())).references.riskControls, 1)
    assert.equal((await db.riskControl.findFirstOrThrow()).title, 'Separate risk title')
  })
  for (const kind of ['soa', 'document'] as const) {
    test(`metadata update versus ${kind} issue: ${order}, snapshot matches serialized revision`, async () => {
      const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
      const parent = kind === 'soa' ? await soa(true) : await document([code])
      if (kind === 'document') await file(parent.id)
      const update = (service: ReturnType<typeof services>) =>
        service.catalogue.update(
          row.id,
          { expectedRevision: 1, titleVi: 'Updated catalogue title', theme: 'PEOPLE' },
          actor(),
        )
      const issue = (service: ReturnType<typeof services>) =>
        kind === 'soa'
          ? service.compliance.issueSoaVersion(parent.id, { issuedAt: '2026-12-05', note: 'Race' }, actor())
          : service.compliance.issueDocument(parent.id, { effectiveFrom: '2026-12-05', note: 'Race' }, actor())
      const outcomes = consumerFirst
        ? await ordered('shared', issue, () => update(normal))
        : await ordered('exclusive', update, () => issue(normal))
      outcomes.forEach(fulfilled)
      const saved =
        kind === 'soa'
          ? await db.soaVersion.findUniqueOrThrow({ where: { id: parent.id } })
          : await db.complianceDocument.findUniqueOrThrow({ where: { id: parent.id } })
      const metadata = parseCatalogueSnapshot(saved.catalogueSnapshot).controls.find(control => control.code === code)!
      assert.equal(metadata.revision, consumerFirst ? 1 : 2)
      assert.equal(metadata.titleVi, consumerFirst ? row.titleVi : 'Updated catalogue title')
      assert.equal(metadata.theme, consumerFirst ? row.theme : 'PEOPLE')
      assert.equal((await db.complianceControl.findUniqueOrThrow({ where: { id: row.id } })).revision, 2)
    })
  }
}

test('two metadata updaters sharing expectedRevision have exactly one winner and one audit', async () => {
  const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
  const acquired = deferred()
  const release = deferred()
  const delayed = services(instrument({ gate: { mode: 'exclusive', acquired, release } }))
  const first = observe(delayed.catalogue.update(row.id, { expectedRevision: 1, title: 'First updater' }, actor()))
  let second: ReturnType<typeof observe> | undefined
  try {
    await deadline(acquired.promise, 'First updater did not acquire catalogue gate')
    second = observe(normal.catalogue.update(row.id, { expectedRevision: 1, title: 'Second updater' }, actor()))
    const until = Date.now() + 2000
    while (!(await locks()).some(lock => !lock.granted && lock.mode === 'ExclusiveLock')) {
      assert.equal(second.state.done, false)
      assert.ok(Date.now() < until, 'Second updater did not wait for catalogue gate')
      await setImmediate()
    }
  } finally {
    release.resolve()
  }
  const one = fulfilled(await first.result)
  rejected(await second!.result, ConflictException)
  assert.equal(one.revision, 2)
  const current = await db.complianceControl.findUniqueOrThrow({ where: { id: row.id } })
  assert.equal(current.title, 'First updater')
  assert.equal(current.revision, 2)
  assert.equal(await db.auditLog.count({ where: { entityId: row.id, action: 'COMPLIANCE_CONTROL_UPDATED' } }), 1)
})

for (const kind of ['create', 'update', 'delete'] as const) {
  test(`catalogue ${kind} rolls back business mutation if audit persistence fails`, async () => {
    const before = await db.complianceControl.findUniqueOrThrow({ where: { code } })
    const auditBefore = await db.auditLog.count()
    const broken = services(
      instrument({
        failAudit: `COMPLIANCE_CONTROL_${kind === 'create' ? 'CREATED' : kind === 'update' ? 'UPDATED' : 'DELETED'}`,
      }),
    )
    const action =
      kind === 'create'
        ? () => broken.catalogue.create(payload, actor())
        : kind === 'update'
          ? () => broken.catalogue.update(before.id, { expectedRevision: 1, title: 'Must roll back' }, actor())
          : () => broken.catalogue.delete(before.id, 1, actor())
    await assert.rejects(action(), /CATALOGUE_AUDIT_FAILURE/)
    assert.deepEqual(await db.complianceControl.findUniqueOrThrow({ where: { id: before.id } }), before)
    assert.equal(await db.complianceControl.count({ where: { code: payload.code } }), 0)
    assert.equal(await db.auditLog.count(), auditBefore)
  })
}

test('SoA issue audit failure rolls back snapshot and superseding the previously issued version', async () => {
  const target = await soa(true)
  const previous = await db.soaVersion.create({
    data: {
      version: 'PREVIOUS',
      scope: 'All',
      status: 'ISSUED',
      createdBy: fixtures.admin.id,
      catalogueSnapshot: captureCatalogueSnapshot(await readCatalogue(db)),
    },
  })
  const before = await db.soaVersion.findMany({ orderBy: { id: 'asc' } })
  const entries = await db.soaEntry.findMany({ orderBy: { id: 'asc' } })
  const auditBefore = await db.auditLog.count()
  const broken = services(instrument({ failAudit: 'SOA_VERSION_ISSUED' }))
  await assert.rejects(
    broken.compliance.issueSoaVersion(target.id, { issuedAt: '2026-12-05', note: 'Rollback' }, actor()),
    /CATALOGUE_AUDIT_FAILURE/,
  )
  assert.deepEqual(await db.soaVersion.findMany({ orderBy: { id: 'asc' } }), before)
  assert.deepEqual(await db.soaEntry.findMany({ orderBy: { id: 'asc' } }), entries)
  assert.equal((await db.soaVersion.findUniqueOrThrow({ where: { id: previous.id } })).status, 'ISSUED')
  assert.equal(await db.auditLog.count(), auditBefore)
})

test('document issue audit failure rolls back both departing drafts and their snapshots', async () => {
  const previous = await document([code])
  const target = await normal.compliance.createDocument(
    {
      documentCode: 'RACE-REPLACEMENT',
      title: 'Replacement',
      type: 'POLICY',
      version: '2',
      ownerId: fixtures.admin.id,
      controlCodes: ['A.5.2'],
      supersedesId: previous.id,
    },
    actor(),
  )
  await file(target.id)
  const before = await db.complianceDocument.findMany({ orderBy: { id: 'asc' } })
  const links = await db.complianceDocumentControl.findMany({
    orderBy: [{ documentId: 'asc' }, { controlCode: 'asc' }],
  })
  const files = await db.complianceDocumentFile.findMany({ orderBy: { id: 'asc' } })
  const auditBefore = await db.auditLog.count()
  const broken = services(instrument({ failAudit: 'COMPLIANCE_DOCUMENT_ISSUED' }))
  await assert.rejects(
    broken.compliance.issueDocument(target.id, { effectiveFrom: '2026-12-05', note: 'Rollback' }, actor()),
    /CATALOGUE_AUDIT_FAILURE/,
  )
  assert.deepEqual(await db.complianceDocument.findMany({ orderBy: { id: 'asc' } }), before)
  assert.deepEqual(
    await db.complianceDocumentControl.findMany({ orderBy: [{ documentId: 'asc' }, { controlCode: 'asc' }] }),
    links,
  )
  assert.deepEqual(await db.complianceDocumentFile.findMany({ orderBy: { id: 'asc' } }), files)
  assert.equal(await db.auditLog.count(), auditBefore)
})

async function orderedDocument(
  first: (service: ReturnType<typeof services>) => Promise<unknown>,
  second: () => Promise<unknown>,
) {
  const acquired = deferred()
  const release = deferred()
  const firstRun = observe(first(services(instrument({ documentRow: { acquired, release } }))))
  let secondRun: ReturnType<typeof observe> | undefined
  try {
    await deadline(acquired.promise, 'First operation did not lock the document row')
    secondRun = observe(second())
    const until = Date.now() + 2000
    for (;;) {
      const waiting = await db.$queryRaw<Array<{ pid: number }>>`
        SELECT pid FROM pg_stat_activity
        WHERE datname = current_database() AND wait_event_type = 'Lock'
          AND query LIKE '%compliance_documents%' AND query LIKE '%FOR UPDATE%'
      `
      if (waiting.length) break
      assert.equal(secondRun.state.done, false, 'Contender bypassed the document row lock')
      assert.ok(Date.now() < until, 'Contender never waited for document row lock')
      await setImmediate()
    }
  } finally {
    release.resolve()
    if (!secondRun) await firstRun.result
  }
  return Promise.all([firstRun.result, secondRun!.result])
}

for (const sourceFirst of [true, false]) {
  test(`source versus metadata shares one revision: source first=${sourceFirst}`, async () => {
    const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
    const source = (service: ReturnType<typeof services>) =>
      service.catalogue.update(
        row.id,
        {
          expectedRevision: 1,
          evidenceSource: { moduleKey: 'barcode', description: 'Nguồn được tuần tự hóa' },
        },
        actor(),
      )
    const metadata = (service: ReturnType<typeof services>) =>
      service.catalogue.update(
        row.id,
        {
          expectedRevision: 1,
          title: 'Metadata winner',
        },
        actor(),
      )
    const outcomes = await ordered(
      'exclusive',
      sourceFirst ? source : metadata,
      () => (sourceFirst ? metadata : source)(normal),
      'exclusive',
    )
    fulfilled(outcomes[0])
    rejected(outcomes[1], ConflictException)
    const saved = await normal.catalogue.get(row.id, actor())
    assert.equal(saved.revision, 2)
    assert.equal(saved.title, sourceFirst ? row.title : 'Metadata winner')
    assert.equal(saved.evidenceSource?.moduleKey ?? null, sourceFirst ? 'barcode' : null)
    assert.equal(await db.auditLog.count({ where: { entityId: row.id } }), 1)
  })
  for (const kind of ['soa', 'document'] as const) {
    test(`source versus ${kind} issue captures a consistent source: source first=${sourceFirst}`, async () => {
      const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
      const parent = kind === 'soa' ? await soa(true) : await document([code])
      if (kind === 'document') await file(parent.id)
      const source = (service: ReturnType<typeof services>) =>
        service.catalogue.update(
          row.id,
          {
            expectedRevision: 1,
            evidenceSource: { moduleKey: 'barcode', description: 'Nguồn được chụp' },
          },
          actor(),
        )
      const issue = (service: ReturnType<typeof services>) =>
        kind === 'soa'
          ? service.compliance.issueSoaVersion(parent.id, { issuedAt: '2026-12-08', note: 'QA' }, actor())
          : service.compliance.issueDocument(parent.id, { effectiveFrom: '2026-12-08', note: 'QA' }, actor())
      const outcomes = sourceFirst
        ? await ordered('exclusive', source, () => issue(normal))
        : await ordered('shared', issue, () => source(normal))
      outcomes.forEach(fulfilled)
      const saved =
        kind === 'soa'
          ? await db.soaVersion.findUniqueOrThrow({ where: { id: parent.id } })
          : await db.complianceDocument.findUniqueOrThrow({ where: { id: parent.id } })
      const snapshot = parseCatalogueSnapshot(saved.catalogueSnapshot)
      if (snapshot.version !== 2) assert.fail('New issue must capture v2')
      const captured = snapshot.controls.find(control => control.code === code)!
      assert.deepEqual(
        captured.evidenceSource,
        sourceFirst
          ? { moduleKey: 'barcode', module: 'Nhập kho', route: '/barcode', description: 'Nguồn được chụp' }
          : null,
      )
      assert.equal(captured.revision, sourceFirst ? 2 : 1)
    })
  }
}

for (const linked of [true, false]) {
  for (const linkFirst of [true, false]) {
    test(`point ${linked ? 'PUT' : 'DELETE'} versus issue takes the same row lock: link first=${linkFirst}`, async () => {
      const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
      const parent = await document(linked ? ['A.5.2'] : [code, 'A.5.2'])
      await file(parent.id)
      const link = (service: ReturnType<typeof services>) =>
        service.compliance.setDocumentControlLink(row.id, parent.id, linked, actor())
      const issue = (service: ReturnType<typeof services>) =>
        service.compliance.issueDocument(
          parent.id,
          {
            effectiveFrom: '2026-12-08',
            note: 'QA row lock',
          },
          actor(),
        )
      const outcomes = await orderedDocument(linkFirst ? link : issue, () => (linkFirst ? issue : link)(normal))
      fulfilled(outcomes[0])
      if (linkFirst) fulfilled(outcomes[1])
      else rejected(outcomes[1], BadRequestException)
      const detail = await normal.compliance.getDocument(parent.id, actor())
      assert.equal(detail.status, 'ISSUED')
      assert.equal(detail.controlLinksRevision, linkFirst ? 2 : 1)
      const wanted = (linkFirst ? linked : !linked) ? [code, 'A.5.2'] : ['A.5.2']
      assert.deepEqual(detail.controls.map(link => link.controlCode).sort(), wanted.sort())
      assert.deepEqual(detail.controlMetadata.map(control => control.code).sort(), wanted.sort())
      assert.equal(detail.files.length, 1)
      assert.equal(
        await db.auditLog.count({
          where: {
            entityId: parent.id,
            action: linked ? 'COMPLIANCE_DOCUMENT_CONTROL_LINKED' : 'COMPLIANCE_DOCUMENT_CONTROL_UNLINKED',
          },
        }),
        linkFirst ? 1 : 0,
      )
    })
    test(`point ${linked ? 'PUT' : 'DELETE'} versus catalogue deletion is serialized: link first=${linkFirst}`, async () => {
      const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
      const parent = await document(linked ? ['A.5.2'] : [code, 'A.5.2'])
      await file(parent.id)
      const link = (service: ReturnType<typeof services>) =>
        service.compliance.setDocumentControlLink(row.id, parent.id, linked, actor())
      const remove = (service: ReturnType<typeof services>) => service.catalogue.delete(row.id, 1, actor())
      const outcomes = linkFirst
        ? await ordered('shared', link, () => remove(normal))
        : await ordered('exclusive', remove, () => link(normal))
      if (linked) {
        fulfilled(outcomes[0])
        rejected(outcomes[1], linkFirst ? ConflictException : NotFoundException)
      } else if (linkFirst) outcomes.forEach(fulfilled)
      else {
        rejected(outcomes[0], ConflictException)
        fulfilled(outcomes[1])
      }
      const detail = await normal.compliance.getDocument(parent.id, actor())
      assert.ok(detail.controls.some(link => link.controlCode === 'A.5.2'))
      assert.equal(detail.files.length, 1)
      assert.equal(detail.controlLinksRevision, linked && !linkFirst ? 1 : 2)
      assert.equal(
        !!(await db.complianceControl.findUnique({ where: { id: row.id } })),
        (linked && linkFirst) || (!linked && !linkFirst),
      )
    })
  }
  test(`point ${linked ? 'PUT' : 'DELETE'} audit failure rolls back links and token`, async () => {
    const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
    const parent = await document(linked ? ['A.5.2'] : [code, 'A.5.2'])
    await file(parent.id)
    const before = await normal.compliance.getDocument(parent.id, actor())
    const audits = await db.auditLog.count()
    const broken = services(
      instrument({ failAudit: linked ? 'COMPLIANCE_DOCUMENT_CONTROL_LINKED' : 'COMPLIANCE_DOCUMENT_CONTROL_UNLINKED' }),
    )
    await assert.rejects(
      broken.compliance.setDocumentControlLink(row.id, parent.id, linked, actor()),
      /CATALOGUE_AUDIT_FAILURE/,
    )
    assert.deepEqual(await normal.compliance.getDocument(parent.id, actor()), before)
    assert.equal(await db.auditLog.count(), audits)
  })
}

test('source and metadata both roll back when their shared audit fails', async () => {
  const row = await db.complianceControl.findUniqueOrThrow({ where: { code } })
  const broken = services(instrument({ failAudit: 'COMPLIANCE_CONTROL_UPDATED' }))
  await assert.rejects(
    broken.catalogue.update(
      row.id,
      {
        expectedRevision: 1,
        title: 'Rollback',
        evidenceSource: { moduleKey: 'assets', description: 'Không được ghi' },
      },
      actor(),
    ),
    /CATALOGUE_AUDIT_FAILURE/,
  )
  assert.deepEqual(await db.complianceControl.findUniqueOrThrow({ where: { id: row.id } }), row)
  assert.equal(await db.auditLog.count(), 0)
})
