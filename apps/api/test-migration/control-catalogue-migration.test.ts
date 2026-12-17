import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { after, test } from 'node:test'
import { PrismaClient } from '@prisma/client'
import { annexControls, annexThemes } from '../src/modules/compliance/annex-a'

// A missing/partial seed, live-history backfill, cascade FK, or repeat reseed
// must fail against real PostgreSQL, not a schema-text assertion.
const url = new URL(process.env.DATABASE_URL || 'postgresql://invalid')
assert.ok(process.env.CONTROL_CATALOGUE_UPGRADE_TOKEN, 'Use the owned disposable upgrade runner.')
assert.equal(url.hostname, '127.0.0.1')
assert.equal(url.pathname, '/catalogue_upgrade_admin')
const admin = new PrismaClient({ datasourceUrl: url.href })
const clients: PrismaClient[] = []
type LegacySnapshot = {
  version: number
  provenance: { source: string; capturedAt: string }
  themes: unknown
  controls: Array<Record<string, unknown>>
}
const stamp = new Date('2026-11-30T03:04:05.000Z')
const businessTables = [
  'users',
  'soa_versions',
  'soa_entries',
  'compliance_documents',
  'compliance_document_controls',
  'compliance_document_files',
  'risk_assessments',
  'risk_items',
  'risk_controls',
  'audit_logs',
]

function deploy(databaseUrl: string, version: 'LEGACY' | 'CURRENT') {
  const schema = process.env[`CONTROL_CATALOGUE_${version}_SCHEMA`]
  assert.ok(schema)
  const result = spawnSync(
    'npm',
    ['exec', '--workspace', '@assetflow/api', '--', 'prisma', 'migrate', 'deploy', '--schema', schema],
    {
      encoding: 'utf8',
      shell: false,
      env: { ...process.env, DATABASE_URL: databaseUrl },
    },
  )
  // Prisma's normal output contains database name/host, never credentials.
  return { status: result.status, output: `${result.stdout || ''}\n${result.stderr || ''}` }
}

async function legacy(name: string, orphan?: 'soa' | 'document') {
  assert.match(name, /^catalogue_upgrade_[a-z_]+$/)
  await admin.$executeRawUnsafe(`CREATE DATABASE "${name}"`)
  const databaseUrl = new URL(url.href)
  databaseUrl.pathname = `/${name}`
  const migrated = deploy(databaseUrl.href, 'LEGACY')
  assert.equal(migrated.status, 0, migrated.output)
  const db = new PrismaClient({ datasourceUrl: databaseUrl.href })
  clients.push(db)
  const actor = randomUUID()
  await db.$executeRaw`INSERT INTO users (id, "employeeCode", username, "fullName", email, role, "updatedAt")
    VALUES (${actor}::uuid, 'UPGRADE', 'upgrade', 'Người kiểm thử', 'upgrade@example.test', 'ADMIN', ${stamp})`
  for (const [index, status] of (['DRAFT', 'ISSUED', 'SUPERSEDED'] as const).entries()) {
    const id = randomUUID()
    await db.$executeRaw`INSERT INTO soa_versions (id, version, status, scope, note, "createdBy", "approvedBy", "approvedAt", "issuedAt", "updatedAt")
      VALUES (${id}::uuid, ${`v${index}`}, ${status}::"SoaStatus", 'Phạm vi cũ', 'Ghi chú giữ nguyên',
      ${actor}::uuid, ${status === 'DRAFT' ? null : actor}::uuid, ${status === 'DRAFT' ? null : stamp},
      ${status === 'DRAFT' ? null : stamp}::date, ${stamp})`
    await db.$executeRaw`INSERT INTO soa_entries (id, "soaVersionId", "controlCode", decision, justification, implementation, "implementationNote", "updatedAt")
      VALUES (${randomUUID()}::uuid, ${id}::uuid, ${orphan === 'soa' && index === 0 ? 'UNKNOWN.SOA' : 'A.5.1'},
      'EXCLUDED', 'Lý do lịch sử', 'PLANNED', 'Không được sửa', ${stamp})`
  }
  const storage = join(process.env.CONTROL_CATALOGUE_FIXTURE_STORAGE!, name)
  mkdirSync(storage, { recursive: true })
  const files: Array<{ path: string; checksum: string }> = []
  for (const [index, status] of (['DRAFT', 'ISSUED', 'SUPERSEDED', 'WITHDRAWN', 'WITHDRAWN'] as const).entries()) {
    const id = randomUUID()
    await db.$executeRaw`INSERT INTO compliance_documents (id, "documentCode", title, type, status, version, summary, "ownerId", "createdBy", "updatedAt", "approvedBy", "approvedAt", "issuedAt", "withdrawnAt")
      VALUES (${id}::uuid, ${`DOC-${index}`}, 'Quy trình cũ', 'PROCEDURE', ${status}::"ComplianceDocumentStatus", '1.0',
      'Nội dung phải bảo toàn', ${actor}::uuid, ${actor}::uuid, ${stamp}, ${status === 'ISSUED' ? actor : null}::uuid,
      ${status === 'ISSUED' ? stamp : null}, ${status === 'ISSUED' ? stamp : null}::date, ${status === 'WITHDRAWN' ? stamp : null})`
    if (index !== 4) {
      await db.$executeRaw`INSERT INTO compliance_document_controls ("documentId", "controlCode")
        VALUES (${id}::uuid, ${orphan === 'document' && index === 0 ? 'UNKNOWN.DOC' : 'A.8.14'})`
    }
    const bytes = Buffer.from(`Bằng chứng gốc ${index}\n`)
    const path = join(storage, `evidence-${index}.txt`)
    writeFileSync(path, bytes)
    const checksum = createHash('sha256').update(bytes).digest('hex')
    files.push({ path, checksum })
    await db.$executeRaw`INSERT INTO compliance_document_files (id, "documentId", "originalName", "storagePath", "mimeType", "fileSize", "checksumSha256", "uploadedBy")
      VALUES (${randomUUID()}::uuid, ${id}::uuid, ${`evidence-${index}.txt`}, ${`${name}/evidence-${index}.txt`}, 'text/plain',
      ${bytes.length}, ${checksum}, ${actor}::uuid)`
  }
  const assessment = randomUUID()
  const risk = randomUUID()
  await db.$executeRaw`INSERT INTO risk_assessments (id, "assessmentNo", title, scope, "ownerId", "createdBy", "startDate", "updatedAt")
    VALUES (${assessment}::uuid, 'RA-UPGRADE', 'Đánh giá cũ', 'Phạm vi', ${actor}::uuid, ${actor}::uuid, ${stamp}::date, ${stamp})`
  await db.$executeRaw`INSERT INTO risk_items (id, "riskNo", "assessmentId", title, category, scenario, threat, vulnerability, likelihood, impact, "inherentScore", "inherentLevel", "ownerId", "createdBy", "updatedAt")
    VALUES (${risk}::uuid, 'R-UPGRADE', ${assessment}::uuid, 'Rủi ro cũ', 'Cũ', 'Kịch bản', 'Mối đe dọa', 'Điểm yếu',
    2, 3, 6, 'MEDIUM', ${actor}::uuid, ${actor}::uuid, ${stamp})`
  for (const code of ['FREE-TEXT-CODE-KEPT', 'A.8.14', 'a.8.14', null]) {
    await db.$executeRaw`INSERT INTO risk_controls (id, "riskId", "controlCode", title, description, framework, "updatedAt")
      VALUES (${randomUUID()}::uuid, ${risk}::uuid, ${code}, 'Tên rủi ro riêng', 'Mô tả riêng', 'Khung riêng', ${stamp})`
  }
  await db.$executeRaw`INSERT INTO audit_logs ("userId", action, "entityType", "entityId", "oldValues", "newValues", "createdAt")
    VALUES (${actor}::uuid, 'LEGACY_FIXTURE', 'RiskItem', ${risk}::uuid, '{"title":"Tên cũ"}'::jsonb, '{"title":"Tên mới"}'::jsonb, ${stamp})`
  const columns = new Map<string, string[]>()
  for (const table of businessTables) {
    const rows = await db.$queryRaw<Array<{ column_name: string }>>`SELECT column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = ${table} ORDER BY ordinal_position`
    assert.ok(rows.length, `Legacy table ${table} must exist.`)
    columns.set(
      table,
      rows.map(row => row.column_name),
    )
  }
  return { db, databaseUrl: databaseUrl.href, columns, files }
}

type Fixture = Awaited<ReturnType<typeof legacy>>
async function fingerprint(fixture: Fixture) {
  const result: Record<string, string> = {}
  for (const [table, columns] of fixture.columns) {
    const selected = columns.map(column => `"${column.replaceAll('"', '""')}"`).join(', ')
    const rows = await fixture.db.$queryRawUnsafe<Array<{ rows: unknown }>>(
      `SELECT COALESCE(jsonb_agg(to_jsonb(r) ORDER BY to_jsonb(r)::text), '[]'::jsonb) AS rows FROM (SELECT ${selected} FROM "${table}") r`,
    )
    result[table] = createHash('sha256').update(JSON.stringify(rows[0].rows)).digest('hex')
  }
  return result
}

async function hasCatalogue(db: PrismaClient) {
  const [row] = await db.$queryRaw<
    Array<{ present: boolean }>
  >`SELECT to_regclass('public.compliance_controls') IS NOT NULL AS present`
  return row.present
}

after(async () => {
  for (const client of clients) await client.$disconnect()
  await admin.$disconnect()
})

test('legacy_upgrade_preserves_business_columns_and_backfills_history', async () => {
  const fixture = await legacy('catalogue_upgrade_history')
  const before = await fingerprint(fixture)
  const migrated = deploy(fixture.databaseUrl, 'CURRENT')
  assert.equal(migrated.status, 0, migrated.output)
  assert.equal(await hasCatalogue(fixture.db), true, 'Upgrade must install the database control catalogue.')
  const drift = spawnSync(
    'npm',
    [
      'exec',
      '--workspace',
      '@assetflow/api',
      '--',
      'prisma',
      'migrate',
      'diff',
      '--from-schema-datasource',
      process.env.CONTROL_CATALOGUE_CURRENT_SCHEMA!,
      '--to-schema-datamodel',
      process.env.CONTROL_CATALOGUE_CURRENT_SCHEMA!,
      '--script',
    ],
    {
      encoding: 'utf8',
      shell: false,
      env: { ...process.env, DATABASE_URL: fixture.databaseUrl },
    },
  )
  assert.equal(drift.status, 0, drift.stderr)
  assert.doesNotMatch(
    drift.stdout,
    /(?:CREATE|ALTER|DROP) TABLE "(?:compliance_controls|soa_entries|compliance_document_controls|soa_versions|compliance_documents)"|risk_controls_controlCode_idx/,
    'No schema drift is allowed in catalogue objects changed by this migration.',
  )
  console.log(`Schema drift outside catalogue scope (not applied):\n${drift.stdout.trim()}`)
  assert.deepEqual(
    await fingerprint(fixture),
    before,
    'Every old business column, ID, link and file row must be unchanged.',
  )
  for (const file of fixture.files)
    assert.equal(createHash('sha256').update(readFileSync(file.path)).digest('hex'), file.checksum)
  const controls = await fixture.db.$queryRaw<
    Array<Record<string, unknown>>
  >`SELECT id, code, theme, title, "titleVi", "sortOrder", revision FROM compliance_controls ORDER BY "sortOrder", code`
  assert.equal(controls.length, 93)
  assert.deepEqual(
    annexThemes.map(theme => controls.filter(control => control.theme === theme.key).length),
    [37, 8, 14, 34],
  )
  assert.deepEqual(
    controls.map(({ id, ...control }) => {
      assert.match(String(id), /^[a-f0-9-]{36}$/)
      return control
    }),
    annexControls.map((control, index) => ({ ...control, sortOrder: index, revision: 1 })),
  )
  const soas = await fixture.db.$queryRaw<
    Array<{ status: string; catalogueSnapshot: LegacySnapshot }>
  >`SELECT status, "catalogueSnapshot" FROM soa_versions ORDER BY version`
  for (const soa of soas) {
    if (soa.status === 'DRAFT') assert.equal(soa.catalogueSnapshot, null)
    else {
      assert.equal(soa.catalogueSnapshot.version, 1)
      assert.equal(soa.catalogueSnapshot.provenance.source, 'MIGRATION_STATIC_20261205')
      assert.ok(Number.isFinite(Date.parse(soa.catalogueSnapshot.provenance.capturedAt)))
      assert.deepEqual(soa.catalogueSnapshot.themes, annexThemes)
      assert.deepEqual(soa.catalogueSnapshot.controls, controls)
    }
  }
  const documents = await fixture.db.$queryRaw<
    Array<{ documentCode: string; status: string; catalogueSnapshot: LegacySnapshot }>
  >`SELECT "documentCode", status, "catalogueSnapshot" FROM compliance_documents ORDER BY "documentCode"`
  for (const document of documents) {
    if (document.status === 'DRAFT') assert.equal(document.catalogueSnapshot, null)
    else {
      assert.equal(document.catalogueSnapshot.provenance.source, 'MIGRATION_STATIC_20261205')
      assert.deepEqual(
        document.catalogueSnapshot.controls,
        document.documentCode === 'DOC-4' ? [] : controls.filter(control => control.code === 'A.8.14'),
      )
    }
  }
  // Restrict means a raw deletion cannot remove a referenced catalogue row.
  await assert.rejects(fixture.db.$executeRaw`DELETE FROM compliance_controls WHERE code = 'A.5.1'`)
  await assert.rejects(fixture.db.$executeRaw`DELETE FROM compliance_controls WHERE code = 'A.8.14'`)
  await assert.rejects(fixture.db.$executeRaw`UPDATE compliance_controls SET code = 'RENAMED' WHERE code = 'A.5.1'`)
  const code = `C${'8'.repeat(79)}`
  await fixture.db
    .$executeRaw`INSERT INTO compliance_controls (id, code, theme, title, "titleVi", "sortOrder", "updatedAt")
    VALUES (${randomUUID()}::uuid, ${code}, 'PEOPLE', 'Long code', 'Mã dài', 100, ${stamp})`
  await fixture.db
    .$executeRaw`UPDATE soa_entries SET "controlCode" = ${code} WHERE "soaVersionId" IN (SELECT id FROM soa_versions WHERE status = 'DRAFT')`
  await fixture.db
    .$executeRaw`UPDATE compliance_document_controls SET "controlCode" = ${code} WHERE "documentId" IN (SELECT id FROM compliance_documents WHERE status = 'DRAFT')`
  await assert.rejects(
    fixture.db.$executeRaw`UPDATE soa_versions SET "catalogueSnapshot" = NULL WHERE status = 'ISSUED'`,
  )
  await assert.rejects(
    fixture.db.$executeRaw`UPDATE compliance_documents SET "catalogueSnapshot" = NULL WHERE status = 'WITHDRAWN'`,
  )

  // Integration fixtures must start from a fresh bootstrap, not preserve a
  // mutable catalogue or leave it empty after the existing TRUNCATE helper.
  const previousUrl = process.env.DATABASE_URL
  process.env.DATABASE_URL = fixture.databaseUrl
  const harness = await import('../test-integration/harness')
  await harness.db.$connect()
  process.env.DATABASE_URL = previousUrl
  clients.push(harness.db)
  await harness.resetBusinessData()
  const resetControls = await harness.db.complianceControl.findMany({ orderBy: { sortOrder: 'asc' } })
  assert.deepEqual(
    resetControls.map(({ code, theme, title, titleVi, sortOrder, revision }) => ({
      code,
      theme,
      title,
      titleVi,
      sortOrder,
      revision,
    })),
    annexControls.map((control, index) => ({ ...control, sortOrder: index, revision: 1 })),
  )
})

for (const source of ['soa', 'document'] as const) {
  test(`orphan_aborts_without_partial_schema_or_deleted_links: ${source}`, async () => {
    const fixture = await legacy(`catalogue_upgrade_orphan_${source}`, source)
    const before = await fingerprint(fixture)
    const migrated = deploy(fixture.databaseUrl, 'CURRENT')
    assert.notEqual(migrated.status, 0, 'An unknown legacy linked code must abort the upgrade.')
    assert.match(migrated.output, /orphan|UNKNOWN\.(SOA|DOC)/i, 'Failure must diagnose the legacy linked code.')
    assert.equal(await hasCatalogue(fixture.db), false, 'The migration transaction must roll back its schema and seed.')
    assert.deepEqual(
      await fingerprint(fixture),
      before,
      'Orphan failure must preserve every old business value and link.',
    )
    const columns = await fixture.db.$queryRaw<
      Array<{ column_name: string }>
    >`SELECT column_name FROM information_schema.columns
      WHERE table_name IN ('soa_versions', 'compliance_documents') AND column_name = 'catalogueSnapshot'`
    assert.equal(columns.length, 0, 'No partial snapshot column may survive rollback.')
  })
}

test('second_deploy_does_not_resurrect_deleted_control', async () => {
  const fixture = await legacy('catalogue_upgrade_repeat')
  const first = deploy(fixture.databaseUrl, 'CURRENT')
  assert.equal(first.status, 0, first.output)
  assert.equal(await hasCatalogue(fixture.db), true, 'Upgrade must install the catalogue before testing repeat deploy.')
  await fixture.db.$executeRaw`DELETE FROM compliance_controls WHERE code = 'A.6.8'`
  const second = deploy(fixture.databaseUrl, 'CURRENT')
  assert.equal(second.status, 0, second.output)
  const [row] = await fixture.db.$queryRaw<
    Array<{ count: number }>
  >`SELECT count(*)::int AS count FROM compliance_controls WHERE code = 'A.6.8'`
  assert.equal(row.count, 0, 'An applied one-time migration must never reseed deleted controls.')
})
