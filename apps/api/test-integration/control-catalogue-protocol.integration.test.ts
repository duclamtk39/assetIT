import assert from 'node:assert/strict'
import test, { after, before, beforeEach } from 'node:test'
import { ComplianceService } from '../src/modules/compliance/compliance.service'
import { DocumentStorage } from '../src/modules/compliance/document-storage'
import { RisksService } from '../src/modules/risks/risks.service'
import { readCatalogue } from '../src/modules/compliance/control-catalogue'
import { createFixtures, db, type Fixtures, requireDatabase, resetBusinessData } from './harness'

requireDatabase()
let fixtures: Fixtures
const queries: string[] = []
const traced = db.$extends({
  query: {
    async $allOperations({ operation, args, query }) {
      if (operation === '$queryRaw') queries.push((args as { sql?: string }).sql ?? JSON.stringify(args))
      return query(args)
    },
  },
})
const service = new ComplianceService(traced as never, new DocumentStorage())
const risks = new RisksService(traced as never)
before(async () => {
  await db.$connect()
})
beforeEach(async () => {
  await resetBusinessData()
  fixtures = await createFixtures()
  queries.length = 0
})
after(async () => {
  await db.$disconnect()
})
const actor = () => fixtures.adminActor
async function sharedFirst(action: () => Promise<unknown>, parents: string[] = [], issuing = false) {
  queries.length = 0
  const value = await action()
  assert.match(
    queries[0] ?? '',
    /pg_advisory_xact_lock_shared/,
    `Catalogue gate must precede parent: ${queries.join('\n')}`,
  )
  if (issuing) assert.match(queries[1] ?? '', /pg_advisory_xact_lock\(270012022\)/)
  let previous = issuing ? 1 : 0
  for (const table of parents) {
    const index = queries.findIndex(
      (sql, index) => index > previous && sql.includes(table) && sql.includes('FOR UPDATE'),
    )
    assert.ok(index > previous, `Missing ordered parent ${table}: ${queries.join('\n')}`)
    previous = index
  }
  return value
}

test('SoA mutations acquire shared catalogue gate before parent and issue gate', async () => {
  const row = (await sharedFirst(() => service.createSoaVersion({ version: 'ONE', scope: 'All' }, actor()))) as any
  await sharedFirst(() => service.updateSoaVersion(row.id, { scope: 'Changed' }, actor()), ['soa_versions'])
  await sharedFirst(
    () => service.upsertSoaEntry(row.id, 'A.5.1', { decision: 'APPLICABLE', justification: 'Reason' }, actor()),
    ['soa_versions'],
  )
  await sharedFirst(() => service.removeSoaEntry(row.id, 'A.5.1', actor()), ['soa_versions'])
  const clone = (await sharedFirst(
    () => service.createSoaVersion({ version: 'TWO', scope: 'All', cloneFromId: row.id }, actor()),
    ['soa_versions'],
  )) as any
  await sharedFirst(() => service.deleteSoaVersion(clone.id, actor()), ['soa_versions'])
  await db.soaEntry.createMany({
    data: (await readCatalogue(db)).map(control => ({
      soaVersionId: row.id,
      controlCode: control.code,
      decision: 'APPLICABLE',
      justification: 'Reason',
    })),
  })
  await sharedFirst(
    () => service.issueSoaVersion(row.id, { issuedAt: '2026-12-05', note: 'Issue' }, actor()),
    ['soa_versions'],
    true,
  )
})

test('document reference mutations and every departure from draft take catalogue gate before parents', async () => {
  const payload = {
    documentCode: 'ONE',
    title: 'One',
    type: 'POLICY',
    version: '1',
    ownerId: fixtures.admin.id,
    controlCodes: ['A.5.1'],
  } as const
  const row = (await sharedFirst(() =>
    service.createDocument({ ...payload, controlCodes: [...payload.controlCodes] }, actor()),
  )) as any
  await sharedFirst(
    () =>
      service.updateDocument(
        row.id,
        { controlCodes: ['A.5.2'], expectedControlLinksRevision: row.controlLinksRevision },
        actor(),
      ),
    ['compliance_documents'],
  )
  const removed = (await sharedFirst(() =>
    service.createDocument({ ...payload, documentCode: 'REMOVE', controlCodes: [] }, actor()),
  )) as any
  await sharedFirst(() => service.deleteDocument(removed.id, actor()), ['compliance_documents'])
  const withdrawn = await service.createDocument({ ...payload, documentCode: 'WITHDRAW', controlCodes: [] }, actor())
  await sharedFirst(
    () => service.withdrawDocument(withdrawn.id, { reason: 'Withdraw' }, actor()),
    ['compliance_documents'],
  )
  await db.complianceDocumentFile.create({
    data: {
      documentId: row.id,
      uploadedBy: fixtures.admin.id,
      originalName: 'p.pdf',
      mimeType: 'application/pdf',
      fileSize: 1,
      checksumSha256: 'a'.repeat(64),
      storagePath: 'test/p.pdf',
    },
  })
  await sharedFirst(
    () => service.issueDocument(row.id, { effectiveFrom: '2026-12-05', note: 'Issue' }, actor()),
    ['compliance_documents'],
  )
})

test('risk free-text references and parent cascade deletes follow catalogue assessment risk child order', async () => {
  const assessment = await db.riskAssessment.create({
    data: {
      assessmentNo: 'CAT',
      title: 'All',
      scope: 'All',
      ownerId: fixtures.admin.id,
      createdBy: fixtures.admin.id,
      startDate: new Date('2026-12-05'),
    },
  })
  const row = await db.riskItem.create({
    data: {
      assessmentId: assessment.id,
      riskNo: 'CAT-R',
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
  const control = (await sharedFirst(
    () =>
      risks.addControl(
        row.id,
        {
          title: 'Independent title',
          controlCode: 'free text '.repeat(8).trim().slice(0, 80),
          framework: 'Other',
          description: 'Separate description',
        },
        actor(),
      ),
    ['risk_assessments', 'risk_items'],
  )) as any
  const updated = (await sharedFirst(
    () => risks.updateControl(control.id, { controlCode: 'A.5.1' }, actor()),
    ['risk_assessments', 'risk_items', 'risk_controls'],
  )) as any
  assert.equal(updated.title, 'Independent title')
  assert.equal(updated.framework, 'Other')
  assert.equal(updated.description, 'Separate description')
  const cleared = (await sharedFirst(
    () => risks.updateControl(control.id, { controlCode: null }, actor()),
    ['risk_assessments', 'risk_items', 'risk_controls'],
  )) as any
  assert.equal(cleared.controlCode, null)
  await sharedFirst(() => risks.deleteControl(control.id, actor()), ['risk_assessments', 'risk_items', 'risk_controls'])
  await risks.addControl(row.id, { title: 'Cascade', controlCode: 'UNKNOWN' }, actor())
  await sharedFirst(() => risks.deleteRisk(row.id, actor()), ['risk_assessments', 'risk_items'])
  assert.equal(await db.riskControl.count(), 0)
  await sharedFirst(() => risks.deleteAssessment(assessment.id, actor()), ['risk_assessments'])
})
