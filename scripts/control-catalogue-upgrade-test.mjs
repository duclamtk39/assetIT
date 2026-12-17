#!/usr/bin/env node
// Exercise a real legacy upgrade in an owned, disposable PostgreSQL container.
import { spawnSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { cpSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const token = randomUUID()
const containerName = `assetflow-catalogue-upgrade-${token.slice(0, 8)}`
const password = randomUUID()
const stage = realpathSync(mkdtempSync(join(tmpdir(), 'assetflow-catalogue-upgrade-')))
const label = 'assetflow.control-catalogue-test'
let containerId
let exitCode = 1
const quiet = (command, args, options = {}) =>
  spawnSync(command, args, { encoding: 'utf8', shell: false, cwd: root, ...options })

try {
  const migrations = join(root, 'apps/api/prisma/migrations')
  for (const version of ['legacy', 'current']) {
    const directory = join(stage, version)
    mkdirSync(join(directory, 'migrations'), { recursive: true, mode: 0o700 })
    cpSync(join(root, 'apps/api/prisma/schema.prisma'), join(directory, 'schema.prisma'))
    cpSync(join(migrations, 'migration_lock.toml'), join(directory, 'migrations/migration_lock.toml'))
    for (const entry of readdirSync(migrations, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue
      if (version === 'legacy' && entry.name > '202609110001_asset_image') continue
      cpSync(join(migrations, entry.name), join(directory, 'migrations', entry.name), { recursive: true })
    }
  }
  const started = quiet('docker', [
    'run',
    '--detach',
    '--name',
    containerName,
    '--label',
    `${label}=${token}`,
    '--env',
    'POSTGRES_USER=assetflow',
    '--env',
    `POSTGRES_PASSWORD=${password}`,
    '--env',
    'POSTGRES_DB=catalogue_upgrade_admin',
    '--publish',
    '127.0.0.1::5432',
    '--tmpfs',
    '/var/lib/postgresql/data:rw,size=256m',
    process.env.INTEGRATION_DB_IMAGE || 'postgres:16-alpine',
  ])
  if (started.status !== 0) throw new Error('Could not start the disposable PostgreSQL container.')
  containerId = started.stdout.trim()
  if (!/^[a-f0-9]{64}$/.test(containerId)) throw new Error('Unexpected disposable container ID.')
  let ready = false
  for (let attempt = 0; attempt < 80; attempt++) {
    if (quiet('docker', ['exec', containerId, 'pg_isready', '-h', '127.0.0.1', '-U', 'assetflow']).status === 0) {
      ready = true
      break
    }
    await new Promise(resolveReady => setTimeout(resolveReady, 250))
  }
  if (!ready) throw new Error('Disposable PostgreSQL did not become ready.')
  const portResult = quiet('docker', [
    'inspect',
    '--format',
    '{{(index (index .NetworkSettings.Ports "5432/tcp") 0).HostPort}}',
    containerId,
  ])
  const port = portResult.stdout.trim()
  if (portResult.status !== 0 || !/^\d+$/.test(port)) throw new Error('Could not resolve disposable loopback port.')
  console.log(`Disposable PostgreSQL: ${containerName}, loopback port ${port}`)
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      'tsx',
      '--test',
      '--test-concurrency=1',
      'apps/api/test-migration/control-catalogue-migration.test.ts',
    ],
    {
      cwd: root,
      stdio: 'inherit',
      shell: false,
      env: {
        ...process.env,
        DATABASE_URL: `postgresql://assetflow:${password}@127.0.0.1:${port}/catalogue_upgrade_admin`,
        CONTROL_CATALOGUE_UPGRADE_TOKEN: token,
        CONTROL_CATALOGUE_LEGACY_SCHEMA: join(stage, 'legacy/schema.prisma'),
        CONTROL_CATALOGUE_CURRENT_SCHEMA: join(stage, 'current/schema.prisma'),
        CONTROL_CATALOGUE_FIXTURE_STORAGE: join(stage, 'files'),
      },
    },
  )
  exitCode = result.status ?? 1
} catch (error) {
  console.error(error instanceof Error ? error.message : 'Upgrade test runner failed.')
} finally {
  // Verify ownership immediately before removing either disposable resource.
  if (containerId) {
    const owner = quiet('docker', ['inspect', '--format', `{{ index .Config.Labels "${label}" }}`, containerId])
    if (owner.status === 0 && owner.stdout.trim() === token) {
      const removed = quiet('docker', ['rm', '--force', '--volumes', containerId])
      if (removed.status !== 0) {
        console.error(`Could not remove owned QA container ${containerName}.`)
        exitCode = 1
      } else console.log(`Removed owned QA container ${containerName}.`)
    } else {
      console.error(`Ownership verification failed; left container ${containerName} untouched.`)
      exitCode = 1
    }
  }
  if (
    isAbsolute(stage) &&
    resolve(stage) === stage &&
    stage.startsWith(`${realpathSync(tmpdir())}/assetflow-catalogue-upgrade-`)
  ) {
    console.log(`Removing owned test staging directory ${stage}.`)
    rmSync(stage, { recursive: true, force: true })
  } else exitCode = 1
}
process.exitCode = exitCode
