import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common'
import { ComplianceDocumentStatus, Prisma, SoaStatus } from '@prisma/client'
import { PrismaService } from '../../database/prisma.service'
import { annexThemes } from './annex-a'
import { DocumentStorage, IncomingFile } from './document-storage'
import {
  captureCatalogueSnapshot,
  catalogueCreatePermissions,
  controlPermissions,
  lockControlCatalogue,
  parseCatalogueSnapshot,
  presentControl,
  type CatalogueControl,
  readCatalogue,
  readControlReferences,
} from './control-catalogue'
import {
  CreateDocumentDto,
  CreateSoaVersionDto,
  IssueDocumentDto,
  IssueSoaDto,
  ListControlEvidenceQuery,
  ListDocumentsQuery,
  UpdateDocumentDto,
  UpdateSoaEntryDto,
  UpdateSoaVersionDto,
  WithdrawDocumentDto,
} from './compliance.dto'
import { evidenceModules } from './evidence-source'

export interface Actor {
  id: string
  role: string
  complianceAccess?: boolean
}

const evidenceDocumentStatuses: ComplianceDocumentStatus[] = ['DRAFT', 'ISSUED']

const documentInclude = {
  owner: { select: { id: true, fullName: true } },
  approver: { select: { id: true, fullName: true } },
  department: { select: { id: true, name: true } },
  controls: { select: { controlCode: true } },
  supersededBy: { select: { id: true } },
  files: {
    select: {
      id: true,
      originalName: true,
      mimeType: true,
      fileSize: true,
      checksumSha256: true,
      createdAt: true,
      uploader: { select: { id: true, fullName: true } },
    },
    orderBy: { createdAt: 'desc' as const },
  },
} satisfies Prisma.ComplianceDocumentInclude

@Injectable()
export class ComplianceService {
  private readonly logger = new Logger(ComplianceService.name)
  constructor(
    private readonly db: PrismaService,
    private readonly storage: DocumentStorage,
  ) {}

  /**
   * ISMS documents are sensitive, so access is not implied by being an operator: an administrator
   * always has it, anyone else must have been granted it explicitly.
   */
  private authorize(actor: Actor) {
    if (actor.role === 'ADMIN' || actor.complianceAccess) return
    throw new ForbiddenException('Chỉ Admin hoặc tài khoản được phân quyền mới truy cập hồ sơ ISO')
  }

  private authorizeDelete(actor: Actor) {
    this.authorize(actor)
    if (actor.role !== 'ADMIN') throw new ForbiddenException('Chỉ Admin được xóa hồ sơ ISO hoặc gỡ quyết định SoA')
  }

  private permissions(status: string, actor: Actor, referenced = false) {
    const editReason = status !== 'DRAFT' ? 'Chỉ sửa được bản nháp. Hãy tạo phiên bản mới.' : undefined
    const deleteReason =
      actor.role !== 'ADMIN'
        ? 'Chỉ Admin được xóa hồ sơ ISO hoặc gỡ quyết định SoA'
        : status !== 'DRAFT'
          ? 'Chỉ xóa được bản nháp'
          : referenced
            ? 'Tài liệu đang được phiên bản khác tham chiếu'
            : undefined
    return {
      canEdit: !editReason,
      canDelete: !deleteReason,
      ...(editReason ? { editReason } : {}),
      ...(deleteReason ? { deleteReason } : {}),
    }
  }

  private date(value?: string | null) {
    if (value === null || value === undefined) return value
    const parsed = new Date(value)
    if (!Number.isFinite(parsed.getTime())) throw new BadRequestException('Ngày không hợp lệ')
    return parsed
  }

  private text(value?: string | null) {
    if (value === undefined) return undefined
    return value?.trim() || null
  }

  private assertDocumentDates(document: { effectiveFrom?: Date | null; nextReviewAt?: Date | null }) {
    if (document.effectiveFrom && document.nextReviewAt && document.nextReviewAt < document.effectiveFrom)
      throw new BadRequestException('Ngày rà soát không được trước ngày hiệu lực')
  }

  private constraintError(error: unknown): never {
    if (error instanceof Prisma.PrismaClientKnownRequestError) {
      if (error.code === 'P2002') throw new BadRequestException('Mã hoặc phiên bản đã tồn tại')
      if (error.code === 'P2003')
        throw new BadRequestException('Hồ sơ đang được tham chiếu hoặc tham chiếu không còn tồn tại')
      if (error.code === 'P2025') throw new NotFoundException('Hồ sơ không còn tồn tại. Hãy tải lại dữ liệu.')
    }
    throw error
  }

  private async cleanupFile(documentId: string, file: { id?: string; storagePath: string }) {
    try {
      await this.storage.remove(file.storagePath)
    } catch (error) {
      this.logger.error({
        event: 'COMPLIANCE_FILE_CLEANUP_FAILED',
        documentId,
        fileId: file.id,
        storagePath: file.storagePath,
        errorCode: error && typeof error === 'object' && 'code' in error ? String(error.code) : 'STORAGE_ERROR',
      })
    }
  }

  private async assertControlCodes(codes: string[], tx: Prisma.TransactionClient) {
    if (!Array.isArray(codes) || codes.length > 1000 || codes.some(code => typeof code !== 'string'))
      throw new BadRequestException('Danh sách kiểm soát không hợp lệ hoặc vượt quá 1.000 mục')
    const catalogue = await readCatalogue(tx)
    const known = new Set(catalogue.map(control => control.code))
    const unknown = codes.filter(code => !known.has(code))
    if (unknown.length) throw new BadRequestException(`Mã kiểm soát không tồn tại: ${unknown.join(', ')}`)
    return [...new Set(codes)]
  }

  private historicalSoa(snapshot: Prisma.JsonValue | null) {
    const parsed = parseCatalogueSnapshot(snapshot)
    if (!parsed.controls.length) throw new ServiceUnavailableException('Snapshot danh mục SoA không hợp lệ')
    return parsed
  }

  private presentDocument<T extends Prisma.ComplianceDocumentGetPayload<{ include: typeof documentInclude }>>(
    document: T,
    actor: Actor,
    catalogue: CatalogueControl[],
  ) {
    const snapshot =
      document.status === ComplianceDocumentStatus.DRAFT ? null : parseCatalogueSnapshot(document.catalogueSnapshot)
    const linked = new Set(document.controls.map(control => control.controlCode))
    const controls = snapshot ? snapshot.controls : catalogue.filter(control => linked.has(control.code))
    if (linked.size !== controls.length || controls.some(control => !linked.has(control.code)))
      throw new ServiceUnavailableException('Snapshot liên kết kiểm soát tài liệu không hợp lệ')
    return {
      ...document,
      catalogueSnapshot: snapshot,
      controlMetadata: controls,
      permissions: this.permissions(document.status, actor, !!document.supersededBy),
    }
  }

  private async documentSnapshot(tx: Prisma.TransactionClient, id: string, historical?: Prisma.JsonValue | null) {
    const links = await tx.complianceDocumentControl.findMany({
      where: { documentId: id },
      select: { controlCode: true },
    })
    const codes = new Set(links.map(link => link.controlCode))
    const snapshot =
      historical === undefined
        ? captureCatalogueSnapshot((await readCatalogue(tx)).filter(control => codes.has(control.code)))
        : parseCatalogueSnapshot(historical)
    if (snapshot.controls.length !== codes.size || snapshot.controls.some(control => !codes.has(control.code)))
      throw new ServiceUnavailableException('Liên kết kiểm soát tài liệu không hợp lệ')
    return snapshot
  }

  private async assertDocumentReferences(
    body: { ownerId?: string; departmentId?: string | null; supersedesId?: string },
    tx: Prisma.TransactionClient = this.db,
  ) {
    if (body.ownerId !== undefined) {
      const owner = await tx.user.findFirst({
        where: { id: body.ownerId, status: 'ACTIVE' },
        select: { id: true },
      })
      if (!owner) throw new BadRequestException('Chủ sở hữu tài liệu không tồn tại hoặc đã ngừng hoạt động')
    }
    if (body.departmentId) {
      const department = await tx.department.findFirst({
        where: { id: body.departmentId, status: 'ACTIVE' },
        select: { id: true },
      })
      if (!department) throw new BadRequestException('Phòng ban không tồn tại hoặc đã ngừng hoạt động')
    }
    if (body.supersedesId) {
      const previous = await tx.complianceDocument.findUnique({
        where: { id: body.supersedesId },
        select: { id: true },
      })
      if (!previous) throw new BadRequestException('Không tìm thấy tài liệu được thay thế')
    }
  }

  private async lockDocument(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "compliance_documents" WHERE "id" = ${id}::uuid FOR UPDATE`
    const document = await tx.complianceDocument.findUnique({ where: { id } })
    if (!document) throw new NotFoundException('Không tìm thấy tài liệu')
    return document
  }

  private async lockDraftDocument(tx: Prisma.TransactionClient, id: string) {
    const document = await this.lockDocument(tx, id)
    if (document.status !== ComplianceDocumentStatus.DRAFT)
      throw new BadRequestException('Chỉ sửa được tài liệu ở trạng thái bản nháp. Hãy tạo phiên bản mới.')
    return document
  }

  private async lockSoa(tx: Prisma.TransactionClient, id: string) {
    await tx.$queryRaw`SELECT "id" FROM "soa_versions" WHERE "id" = ${id}::uuid FOR UPDATE`
    const version = await tx.soaVersion.findUnique({ where: { id }, include: { entries: true } })
    if (!version) throw new NotFoundException('Không tìm thấy phiên bản Tuyên bố áp dụng')
    return version
  }

  private async lockDraftSoa(tx: Prisma.TransactionClient, id: string) {
    const version = await this.lockSoa(tx, id)
    if (version.status !== SoaStatus.DRAFT)
      throw new BadRequestException('Chỉ sửa được Tuyên bố áp dụng ở trạng thái bản nháp. Hãy tạo phiên bản mới.')
    return version
  }

  private async audit(
    tx: Prisma.TransactionClient,
    actorId: string,
    action: string,
    entityType: string,
    entityId: string,
    values: Record<string, unknown>,
    oldValues?: Record<string, unknown>,
  ) {
    await tx.auditLog.create({
      data: {
        userId: actorId,
        action,
        entityType,
        entityId,
        newValues: JSON.parse(JSON.stringify(values)) as Prisma.InputJsonValue,
        oldValues:
          oldValues === undefined ? undefined : (JSON.parse(JSON.stringify(oldValues)) as Prisma.InputJsonValue),
      },
    })
  }

  // -------------------------------------------------------------------------
  // Annex A catalogue
  // -------------------------------------------------------------------------

  /**
   * The control set plus, for each control, whether the current SoA covers it and what already
   * evidences it. This is what makes the screen answer "show me A.5.11" in one step.
   */
  async catalogue(actor: Actor) {
    this.authorize(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const controls = await readCatalogue(tx)
      const references = await readControlReferences(
        tx,
        controls.map(control => control.code),
      )
      const issued = await tx.soaVersion.findFirst({
        where: { status: SoaStatus.ISSUED },
        orderBy: { issuedAt: 'desc' },
        include: { entries: true },
      })
      const entries = new Map((issued?.entries || []).map(entry => [entry.controlCode, entry]))
      const documents = await tx.complianceDocumentControl.findMany({
        where: { document: { status: { in: evidenceDocumentStatuses } } },
        select: {
          controlCode: true,
          document: { select: { id: true, documentCode: true, title: true, status: true } },
        },
      })
      const byControl = new Map<string, Array<(typeof documents)[number]['document']>>()
      for (const row of documents) {
        const list = byControl.get(row.controlCode) || []
        list.push(row.document)
        byControl.set(row.controlCode, list)
      }
      return {
        standard: 'ISO/IEC 27001:2022',
        themes: annexThemes,
        permissions: catalogueCreatePermissions(actor),
        soa: issued
          ? { id: issued.id, version: issued.version, issuedAt: issued.issuedAt, status: issued.status }
          : null,
        controls: controls.map(control => {
          const entry = entries.get(control.code)
          const refs = references.get(control.code)!
          return {
            ...control,
            references: refs,
            permissions: controlPermissions(actor, refs),
            decision: entry?.decision ?? null,
            justification: entry?.justification ?? null,
            implementation: entry?.implementation ?? null,
            documents: byControl.get(control.code) || [],
          }
        }),
      }
    })
  }

  async getControlEvidence(id: string, query: ListControlEvidenceQuery, actor: Actor) {
    this.authorize(actor)
    const { page = 1, limit = 20 } = query
    return this.db.$transaction(
      async tx => {
        await lockControlCatalogue(tx, 'shared')
        const row = await tx.complianceControl.findUnique({ where: { id } })
        if (!row) throw new NotFoundException('Không tìm thấy kiểm soát')
        const where = { controls: { some: { controlCode: row.code } } }
        const [documents, total] = await Promise.all([
          tx.complianceDocument.findMany({
            where,
            select: {
              id: true,
              documentCode: true,
              title: true,
              status: true,
              supersededBy: { select: { id: true } },
              _count: { select: { files: true } },
            },
            orderBy: [{ documentCode: 'asc' }, { id: 'asc' }],
            skip: (page - 1) * limit,
            take: limit,
          }),
          tx.complianceDocument.count({ where }),
        ])
        const { canCreate: canEditSource, createReason: editSourceReason } = catalogueCreatePermissions(actor)
        return {
          control: presentControl(row),
          modules: evidenceModules,
          permissions: {
            canEditSource,
            ...(editSourceReason ? { editSourceReason } : {}),
            canManageDocuments: true,
          },
          documents: {
            data: documents.map(({ supersededBy, _count, ...document }) => ({
              ...document,
              fileCount: _count.files,
              permissions: this.permissions(document.status, actor, !!supersededBy),
            })),
            total,
            page,
            limit,
          },
        }
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )
  }

  async setDocumentControlLink(id: string, documentId: string, linked: boolean, actor: Actor) {
    this.authorize(actor)
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        const control = await tx.complianceControl.findUnique({ where: { id }, select: { code: true } })
        if (!control) throw new NotFoundException('Không tìm thấy kiểm soát')
        const document = await this.lockDraftDocument(tx, documentId)
        const key = { documentId, controlCode: control.code }
        const where = { documentId_controlCode: key }
        const exists = !!(await tx.complianceDocumentControl.findUnique({ where }))
        if (exists === linked) return { documentId, linked, controlLinksRevision: document.controlLinksRevision }

        if (linked) {
          const total = await tx.complianceDocumentControl.count({ where: { documentId } })
          if (total >= 1000) throw new BadRequestException('Tài liệu chỉ được liên kết tối đa 1.000 kiểm soát')
          await tx.complianceDocumentControl.create({ data: key })
        } else {
          await tx.complianceDocumentControl.delete({ where })
        }

        const { controlLinksRevision } = await tx.complianceDocument.update({
          where: { id: documentId },
          data: { controlLinksRevision: { increment: 1 } },
          select: { controlLinksRevision: true },
        })
        await this.audit(
          tx,
          actor.id,
          linked ? 'COMPLIANCE_DOCUMENT_CONTROL_LINKED' : 'COMPLIANCE_DOCUMENT_CONTROL_UNLINKED',
          'ComplianceDocument',
          documentId,
          { controlId: id, controlCode: control.code, linked, controlLinksRevision },
          {
            controlId: id,
            controlCode: control.code,
            linked: exists,
            controlLinksRevision: document.controlLinksRevision,
          },
        )
        return { documentId, linked, controlLinksRevision }
      })
      .catch(error => this.constraintError(error))
  }

  // -------------------------------------------------------------------------
  // Statement of Applicability (ISO/IEC 27001:2022 §6.1.3(d))
  // -------------------------------------------------------------------------

  async listSoaVersions(actor: Actor) {
    this.authorize(actor)
    const versions = await this.db.soaVersion.findMany({
      orderBy: [{ issuedAt: 'desc' }, { createdAt: 'desc' }],
      include: {
        approver: { select: { id: true, fullName: true } },
        creator: { select: { id: true, fullName: true } },
        _count: { select: { entries: true } },
      },
    })
    return versions.map(version => ({
      ...version,
      catalogueSnapshot: version.status === SoaStatus.DRAFT ? null : this.historicalSoa(version.catalogueSnapshot),
      permissions: this.permissions(version.status, actor),
    }))
  }

  async getSoaVersion(id: string, actor: Actor) {
    this.authorize(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const version = await tx.soaVersion.findUnique({
        where: { id },
        include: {
          approver: { select: { id: true, fullName: true } },
          creator: { select: { id: true, fullName: true } },
          entries: true,
        },
      })
      if (!version) throw new NotFoundException('Không tìm thấy phiên bản Tuyên bố áp dụng')
      const snapshot = version.status === SoaStatus.DRAFT ? null : this.historicalSoa(version.catalogueSnapshot)
      const controls = snapshot ? snapshot.controls : await readCatalogue(tx)
      const entries = new Map(version.entries.map(entry => [entry.controlCode, entry]))
      return {
        ...version,
        catalogueSnapshot: snapshot,
        themes: snapshot ? snapshot.themes : annexThemes,
        permissions: this.permissions(version.status, actor),
        entries: controls.map(control => ({
          ...control,
          entry: entries.get(control.code) ?? null,
        })),
      }
    })
  }

  async createSoaVersion(body: CreateSoaVersionDto, actor: Actor) {
    this.authorize(actor)
    const version = body.version.trim()
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        const source = body.cloneFromId ? await this.lockSoa(tx, body.cloneFromId) : null
        if (source && source.status !== SoaStatus.DRAFT) this.historicalSoa(source.catalogueSnapshot)
        const codes = new Set((await readCatalogue(tx)).map(control => control.code))
        const copied = source?.entries.filter(entry => codes.has(entry.controlCode)) ?? []
        const created = await tx.soaVersion.create({
          data: {
            version,
            scope: body.scope.trim(),
            note: this.text(body.note),
            createdBy: actor.id,
            entries: source
              ? {
                  create: copied.map(entry => ({
                    controlCode: entry.controlCode,
                    decision: entry.decision,
                    justification: entry.justification,
                    implementation: entry.implementation,
                    implementationNote: entry.implementationNote,
                  })),
                }
              : undefined,
          },
        })
        await this.audit(tx, actor.id, 'SOA_VERSION_CREATED', 'SoaVersion', created.id, {
          ...created,
          clonedFrom: source?.version ?? null,
          entriesCopied: copied.length,
        })
        return { ...created, permissions: this.permissions(created.status, actor) }
      })
      .catch(error => this.constraintError(error))
  }

  async updateSoaVersion(id: string, body: UpdateSoaVersionDto, actor: Actor) {
    this.authorize(actor)
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        const before = await this.lockDraftSoa(tx, id)
        const updated = await tx.soaVersion.update({
          where: { id },
          data: { version: body.version?.trim(), scope: body.scope?.trim(), note: this.text(body.note) },
        })
        await this.audit(tx, actor.id, 'SOA_VERSION_UPDATED', 'SoaVersion', id, updated, before)
        return { ...updated, permissions: this.permissions(updated.status, actor) }
      })
      .catch(error => this.constraintError(error))
  }

  async deleteSoaVersion(id: string, actor: Actor) {
    this.authorizeDelete(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const before = await this.lockDraftSoa(tx, id)
      await this.audit(
        tx,
        actor.id,
        'SOA_VERSION_DELETED',
        'SoaVersion',
        id,
        { deleted: true, entriesDeleted: before.entries.length },
        before,
      )
      await tx.soaVersion.delete({ where: { id } })
      return { deleted: true }
    })
  }

  async removeSoaEntry(id: string, controlCode: string, actor: Actor) {
    this.authorizeDelete(actor)
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const version = await this.lockDraftSoa(tx, id)
      await this.assertControlCodes([controlCode], tx)
      const before = version.entries.find(entry => entry.controlCode === controlCode)
      if (!before) throw new NotFoundException('Không tìm thấy quyết định áp dụng')
      await this.audit(
        tx,
        actor.id,
        'SOA_ENTRY_DELETED',
        'SoaVersion',
        id,
        { deleted: true, version: version.version, controlCode },
        before,
      )
      await tx.soaEntry.delete({ where: { id: before.id } })
      return { deleted: true }
    })
  }

  async upsertSoaEntry(versionId: string, controlCode: string, body: UpdateSoaEntryDto, actor: Actor) {
    this.authorize(actor)
    const version = await this.db.soaVersion.findUnique({ where: { id: versionId } })
    if (!version) throw new NotFoundException('Không tìm thấy phiên bản Tuyên bố áp dụng')
    // An issued SoA is the document that was shown to the auditor; changing it would rewrite history.
    if (version.status !== SoaStatus.DRAFT)
      throw new BadRequestException('Chỉ sửa được Tuyên bố áp dụng ở trạng thái bản nháp. Hãy tạo phiên bản mới.')
    const data = {
      decision: body.decision,
      justification: body.justification.trim(),
      implementation: body.implementation,
      implementationNote: this.text(body.implementationNote),
    }
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const locked = await this.lockDraftSoa(tx, versionId)
      await this.assertControlCodes([controlCode], tx)
      const before = locked.entries.find(entry => entry.controlCode === controlCode)
      const updated = await tx.soaEntry.upsert({
        where: { soaVersionId_controlCode: { soaVersionId: versionId, controlCode } },
        create: { soaVersionId: versionId, controlCode, ...data },
        update: data,
      })
      await this.audit(
        tx,
        actor.id,
        'SOA_ENTRY_UPDATED',
        'SoaVersion',
        versionId,
        { ...updated, version: locked.version },
        before,
      )
      return updated
    })
  }

  async issueSoaVersion(id: string, body: IssueSoaDto, actor: Actor) {
    this.authorize(actor)
    const version = await this.db.soaVersion.findUnique({ where: { id }, include: { entries: true } })
    if (!version) throw new NotFoundException('Không tìm thấy phiên bản Tuyên bố áp dụng')
    if (version.status !== SoaStatus.DRAFT) throw new BadRequestException('Phiên bản này đã được ban hành')
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      // Serialize issuance even when no current version exists to lock.
      await tx.$queryRaw`SELECT 1 FROM pg_advisory_xact_lock(270012022)`
      const currentIds = await tx.soaVersion.findMany({ where: { status: SoaStatus.ISSUED }, select: { id: true } })
      const parents = new Map<string, Awaited<ReturnType<typeof this.lockSoa>>>()
      for (const parentId of [...new Set([id, ...currentIds.map(version => version.id)])].sort())
        parents.set(
          parentId,
          parentId === id ? await this.lockDraftSoa(tx, parentId) : await this.lockSoa(tx, parentId),
        )
      const locked = parents.get(id)!
      for (const previous of parents.values())
        if (previous.status === SoaStatus.ISSUED) this.historicalSoa(previous.catalogueSnapshot)
      // §6.1.3(d) needs a decision and a reason for every control, not only the ones in use.
      const controls = await readCatalogue(tx)
      if (!controls.length) throw new BadRequestException('Danh mục kiểm soát đang rỗng, không thể ban hành SoA')
      const covered = new Map(locked.entries.map(entry => [entry.controlCode, entry]))
      const missing = controls.filter(control => {
        const entry = covered.get(control.code)
        return !entry || !['APPLICABLE', 'EXCLUDED'].includes(entry.decision) || !entry.justification.trim()
      })
      if (missing.length)
        throw new BadRequestException(
          `Còn ${missing.length} kiểm soát chưa có quyết định áp dụng và lý do: ${missing
            .slice(0, 5)
            .map(control => control.code)
            .join(', ')}${missing.length > 5 ? '…' : ''}`,
        )
      await tx.soaVersion.updateMany({
        where: { status: SoaStatus.ISSUED },
        data: { status: SoaStatus.SUPERSEDED },
      })
      const issued = await tx.soaVersion.update({
        where: { id },
        data: {
          status: SoaStatus.ISSUED,
          catalogueSnapshot: captureCatalogueSnapshot(controls),
          issuedAt: new Date(body.issuedAt),
          approvedBy: actor.id,
          approvedAt: new Date(),
          note: body.note.trim(),
        },
      })
      await this.audit(tx, actor.id, 'SOA_VERSION_ISSUED', 'SoaVersion', id, {
        version: issued.version,
        issuedAt: body.issuedAt,
      })
      return issued
    })
  }

  // -------------------------------------------------------------------------
  // Documented information (ISO/IEC 27001:2022 §7.5)
  // -------------------------------------------------------------------------

  async listDocuments(query: ListDocumentsQuery, actor: Actor) {
    this.authorize(actor)
    const term = query.search?.trim()
    const text = term ? { contains: term, mode: 'insensitive' as const } : undefined
    const where: Prisma.ComplianceDocumentWhereInput = {
      type: query.type,
      status: query.status,
      AND: query.reviewDue ? [{ status: ComplianceDocumentStatus.ISSUED }] : undefined,
      ownerId: query.ownerId,
      controls: query.controlCode ? { some: { controlCode: query.controlCode } } : undefined,
      nextReviewAt: query.reviewDue ? { lt: new Date() } : undefined,
      OR: text ? [{ documentCode: text }, { title: text }, { summary: text }] : undefined,
    }
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const [data, total, controls] = await Promise.all([
        tx.complianceDocument.findMany({
          where,
          include: documentInclude,
          orderBy: [{ status: 'asc' }, { documentCode: 'asc' }],
          skip: ((query.page ?? 1) - 1) * (query.limit ?? 20),
          take: query.limit ?? 20,
        }),
        tx.complianceDocument.count({ where }),
        readCatalogue(tx),
      ])
      return {
        data: data.map(document => this.presentDocument(document, actor, controls)),
        total,
        page: query.page ?? 1,
        limit: query.limit ?? 20,
      }
    })
  }

  async getDocument(id: string, actor: Actor) {
    this.authorize(actor)
    return this.db.$transaction(
      async tx => {
        await lockControlCatalogue(tx, 'shared')
        const document = await tx.complianceDocument.findUnique({ where: { id }, include: documentInclude })
        if (!document) throw new NotFoundException('Không tìm thấy tài liệu')
        return this.presentDocument(
          document,
          actor,
          document.status === ComplianceDocumentStatus.DRAFT ? await readCatalogue(tx) : [],
        )
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead },
    )
  }

  async createDocument(body: CreateDocumentDto, actor: Actor) {
    this.authorize(actor)
    const documentCode = body.documentCode.trim().toUpperCase()
    this.assertDocumentDates({
      effectiveFrom: this.date(body.effectiveFrom),
      nextReviewAt: this.date(body.nextReviewAt),
    })
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        const codes = await this.assertControlCodes(body.controlCodes || [], tx)
        await this.assertDocumentReferences(body, tx)
        // A version-chain reference and deletion of its source must take the same parent lock.
        if (body.supersedesId) await this.lockDocument(tx, body.supersedesId)
        const created = await tx.complianceDocument.create({
          data: {
            documentCode,
            title: body.title.trim(),
            type: body.type,
            version: body.version.trim(),
            summary: this.text(body.summary),
            ownerId: body.ownerId,
            departmentId: body.departmentId,
            issuedAt: this.date(body.issuedAt),
            effectiveFrom: this.date(body.effectiveFrom),
            nextReviewAt: this.date(body.nextReviewAt),
            supersedesId: body.supersedesId,
            createdBy: actor.id,
            controls: { create: codes.map(controlCode => ({ controlCode })) },
          },
          include: documentInclude,
        })
        await this.audit(tx, actor.id, 'COMPLIANCE_DOCUMENT_CREATED', 'ComplianceDocument', created.id, created)
        return this.presentDocument(created, actor, await readCatalogue(tx))
      })
      .catch(error => this.constraintError(error))
  }

  async updateDocument(id: string, body: UpdateDocumentDto, actor: Actor) {
    this.authorize(actor)
    const expected = body.expectedControlLinksRevision
    if (
      body.controlCodes !== undefined &&
      (typeof expected !== 'number' || !Number.isInteger(expected) || expected < 1 || expected > 2147483647)
    )
      throw new BadRequestException('expectedControlLinksRevision phải là số nguyên dương khi thay liên kết kiểm soát')
    return this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        const locked = await this.lockDraftDocument(tx, id)
        if (body.controlCodes !== undefined && expected !== locked.controlLinksRevision)
          throw new ConflictException(
            'Liên kết kiểm soát đã thay đổi. Hãy tải lại tài liệu để đối chiếu trước khi lưu.',
          )
        const codes = body.controlCodes !== undefined ? await this.assertControlCodes(body.controlCodes, tx) : undefined
        await this.assertDocumentReferences(body, tx)
        const before = await tx.complianceDocument.findUniqueOrThrow({ where: { id }, include: documentInclude })
        const data = {
          title: body.title?.trim(),
          type: body.type,
          version: body.version?.trim(),
          summary: this.text(body.summary),
          ownerId: body.ownerId,
          departmentId: body.departmentId,
          issuedAt: this.date(body.issuedAt),
          effectiveFrom: this.date(body.effectiveFrom),
          nextReviewAt: this.date(body.nextReviewAt),
        }
        this.assertDocumentDates({
          effectiveFrom: data.effectiveFrom === undefined ? locked.effectiveFrom : data.effectiveFrom,
          nextReviewAt: data.nextReviewAt === undefined ? locked.nextReviewAt : data.nextReviewAt,
        })
        const existing = new Set(before.controls.map(link => link.controlCode))
        const wanted = new Set(codes ?? existing)
        const removed = [...existing].filter(code => !wanted.has(code))
        const added = [...wanted].filter(code => !existing.has(code))
        const linksChanged = removed.length > 0 || added.length > 0
        const metadataChanged = Object.entries(data).some(([key, value]) => {
          if (value === undefined) return false
          const previous = locked[key as keyof typeof data]
          return value instanceof Date && previous instanceof Date
            ? value.toISOString().slice(0, 10) !== previous.toISOString().slice(0, 10)
            : value !== previous
        })
        if (!linksChanged && !metadataChanged) return this.presentDocument(before, actor, await readCatalogue(tx))
        if (removed.length)
          await tx.complianceDocumentControl.deleteMany({ where: { documentId: id, controlCode: { in: removed } } })
        if (added.length)
          await tx.complianceDocumentControl.createMany({
            data: added.map(controlCode => ({ documentId: id, controlCode })),
          })
        const updated = await tx.complianceDocument.update({
          where: { id },
          data: { ...data, ...(linksChanged ? { controlLinksRevision: { increment: 1 } } : {}) },
          include: documentInclude,
        })
        await this.audit(tx, actor.id, 'COMPLIANCE_DOCUMENT_UPDATED', 'ComplianceDocument', id, updated, before)
        return this.presentDocument(updated, actor, await readCatalogue(tx))
      })
      .catch(error => this.constraintError(error))
  }

  async deleteDocument(id: string, actor: Actor) {
    this.authorizeDelete(actor)
    const files = await this.db
      .$transaction(async tx => {
        await lockControlCatalogue(tx, 'shared')
        await this.lockDraftDocument(tx, id)
        const before = await tx.complianceDocument.findUniqueOrThrow({
          where: { id },
          include: { controls: true, files: true, supersededBy: { select: { id: true } } },
        })
        if (before.supersededBy)
          throw new BadRequestException('Tài liệu đang được phiên bản khác tham chiếu, không thể xóa')
        await this.audit(
          tx,
          actor.id,
          'COMPLIANCE_DOCUMENT_DELETED',
          'ComplianceDocument',
          id,
          { deleted: true, filesDeleted: before.files.length, controlsDeleted: before.controls.length },
          before,
        )
        await tx.complianceDocument.delete({ where: { id } })
        return before.files
      })
      .catch(error => this.constraintError(error))
    for (const file of files) await this.cleanupFile(id, file)
    return { deleted: true }
  }

  /**
   * Issuing puts a document in force. If it replaces an earlier issue, that one becomes SUPERSEDED
   * in the same transaction so two versions are never both current.
   */
  async issueDocument(id: string, body: IssueDocumentDto, actor: Actor) {
    this.authorize(actor)
    const current = await this.db.complianceDocument.findUnique({ where: { id } })
    if (!current) throw new NotFoundException('Không tìm thấy tài liệu')
    if (current.status !== ComplianceDocumentStatus.DRAFT)
      throw new BadRequestException('Chỉ ban hành được tài liệu ở trạng thái bản nháp')
    const files = await this.db.complianceDocumentFile.count({ where: { documentId: id } })
    if (!files) throw new BadRequestException('Phải đính kèm ít nhất một tệp trước khi ban hành')
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const reference = await tx.complianceDocument.findUnique({ where: { id }, select: { supersedesId: true } })
      if (!reference) throw new NotFoundException('Không tìm thấy tài liệu')
      const parents = new Map<string, Awaited<ReturnType<typeof this.lockDocument>>>()
      for (const parentId of [...new Set([id, ...(reference.supersedesId ? [reference.supersedesId] : [])])].sort())
        parents.set(parentId, await this.lockDocument(tx, parentId))
      const locked = parents.get(id)!
      if (locked.status !== ComplianceDocumentStatus.DRAFT)
        throw new BadRequestException('Chỉ ban hành được tài liệu ở trạng thái bản nháp')
      if (locked.supersedesId !== reference.supersedesId)
        throw new BadRequestException('Chuỗi phiên bản đã thay đổi. Hãy tải lại dữ liệu.')
      const snapshot = await this.documentSnapshot(tx, id)
      this.assertDocumentDates({
        effectiveFrom: new Date(body.effectiveFrom),
        nextReviewAt: body.nextReviewAt === undefined ? locked.nextReviewAt : this.date(body.nextReviewAt),
      })
      const currentFiles = await tx.complianceDocumentFile.count({ where: { documentId: id } })
      if (!currentFiles) throw new BadRequestException('Phải đính kèm ít nhất một tệp trước khi ban hành')
      if (locked.supersedesId) {
        const previous = parents.get(locked.supersedesId)!
        const previousSnapshot =
          previous.status === ComplianceDocumentStatus.DRAFT
            ? await this.documentSnapshot(tx, previous.id)
            : await this.documentSnapshot(tx, previous.id, previous.catalogueSnapshot)
        await tx.complianceDocument.update({
          where: { id: previous.id },
          data: { status: ComplianceDocumentStatus.SUPERSEDED, catalogueSnapshot: previousSnapshot },
        })
      }
      const issued = await tx.complianceDocument.update({
        where: { id },
        data: {
          status: ComplianceDocumentStatus.ISSUED,
          catalogueSnapshot: snapshot,
          issuedAt: new Date(),
          effectiveFrom: new Date(body.effectiveFrom),
          nextReviewAt: this.date(body.nextReviewAt),
          approvedBy: actor.id,
          approvedAt: new Date(),
        },
        include: documentInclude,
      })
      await this.audit(tx, actor.id, 'COMPLIANCE_DOCUMENT_ISSUED', 'ComplianceDocument', id, {
        documentCode: issued.documentCode,
        version: issued.version,
        note: body.note.trim(),
      })
      return this.presentDocument(issued, actor, [])
    })
  }

  async withdrawDocument(id: string, body: WithdrawDocumentDto, actor: Actor) {
    this.authorize(actor)
    const current = await this.db.complianceDocument.findUnique({ where: { id } })
    if (!current) throw new NotFoundException('Không tìm thấy tài liệu')
    if (current.status === ComplianceDocumentStatus.WITHDRAWN) throw new BadRequestException('Tài liệu đã được thu hồi')
    return this.db.$transaction(async tx => {
      await lockControlCatalogue(tx, 'shared')
      const locked = await this.lockDocument(tx, id)
      if (locked.status === ComplianceDocumentStatus.WITHDRAWN)
        throw new BadRequestException('Tài liệu đã được thu hồi')
      const withdrawn = await tx.complianceDocument.update({
        where: { id },
        data: {
          status: ComplianceDocumentStatus.WITHDRAWN,
          withdrawnAt: new Date(),
          catalogueSnapshot:
            locked.status === ComplianceDocumentStatus.DRAFT
              ? await this.documentSnapshot(tx, id)
              : await this.documentSnapshot(tx, id, locked.catalogueSnapshot),
        },
        include: documentInclude,
      })
      await this.audit(tx, actor.id, 'COMPLIANCE_DOCUMENT_WITHDRAWN', 'ComplianceDocument', id, {
        documentCode: withdrawn.documentCode,
        reason: body.reason.trim(),
      })
      return this.presentDocument(withdrawn, actor, [])
    })
  }

  // -------------------------------------------------------------------------
  // Files
  // -------------------------------------------------------------------------

  async addFile(documentId: string, file: IncomingFile, actor: Actor) {
    this.authorize(actor)
    const document = await this.db.complianceDocument.findUnique({ where: { id: documentId } })
    if (!document) throw new NotFoundException('Không tìm thấy tài liệu')
    if (document.status !== ComplianceDocumentStatus.DRAFT)
      throw new BadRequestException('Chỉ đính kèm được tệp khi tài liệu còn là bản nháp')
    const stored = await this.storage.save(file)
    try {
      return await this.db.$transaction(async tx => {
        await this.lockDraftDocument(tx, documentId)
        const created = await tx.complianceDocumentFile.create({
          data: { documentId, uploadedBy: actor.id, ...stored },
        })
        await this.audit(tx, actor.id, 'COMPLIANCE_FILE_UPLOADED', 'ComplianceDocument', documentId, {
          fileId: created.id,
          originalName: stored.originalName,
          checksumSha256: stored.checksumSha256,
        })
        return created
      })
    } catch (error) {
      // The bytes are already on disk; without this the volume collects files no record points at.
      await this.cleanupFile(documentId, stored)
      throw error
    }
  }

  async fileForDownload(fileId: string, actor: Actor) {
    this.authorize(actor)
    const file = await this.db.complianceDocumentFile.findUnique({ where: { id: fileId } })
    if (!file) throw new NotFoundException('Không tìm thấy tệp')
    return {
      file,
      stream: this.storage.stream(file.storagePath),
      contentDisposition: this.storage.contentDisposition(file.originalName),
    }
  }

  async removeFile(fileId: string, actor: Actor) {
    this.authorize(actor)
    const file = await this.db.complianceDocumentFile.findUnique({
      where: { id: fileId },
      include: { document: { select: { id: true, status: true, documentCode: true } } },
    })
    if (!file) throw new NotFoundException('Không tìm thấy tệp')
    if (file.document.status !== ComplianceDocumentStatus.DRAFT)
      throw new BadRequestException('Chỉ gỡ được tệp khi tài liệu còn là bản nháp')
    await this.db.$transaction(async tx => {
      await this.lockDraftDocument(tx, file.document.id)
      const current = await tx.complianceDocumentFile.findUnique({ where: { id: fileId } })
      if (!current) throw new NotFoundException('Không tìm thấy tệp')
      await this.audit(
        tx,
        actor.id,
        'COMPLIANCE_FILE_REMOVED',
        'ComplianceDocument',
        file.document.id,
        { fileId, removed: true },
        current,
      )
      await tx.complianceDocumentFile.delete({ where: { id: fileId } })
    })
    await this.cleanupFile(file.document.id, file)
    return { removed: true }
  }

  // -------------------------------------------------------------------------
  // Access and overview
  // -------------------------------------------------------------------------

  async operators(actor: Actor) {
    this.authorize(actor)
    return this.db.user.findMany({
      where: { status: 'ACTIVE', OR: [{ role: 'ADMIN' }, { complianceAccess: true }] },
      select: { id: true, fullName: true, role: true, complianceAccess: true },
      orderBy: { fullName: 'asc' },
    })
  }

  async summary(actor: Actor) {
    this.authorize(actor)
    const [issued, byStatus, reviewDue, soa, controls, documentLinks] = await Promise.all([
      this.db.complianceDocument.count({ where: { status: ComplianceDocumentStatus.ISSUED } }),
      this.db.complianceDocument.groupBy({ by: ['status'], _count: { _all: true } }),
      this.db.complianceDocument.count({
        where: { status: ComplianceDocumentStatus.ISSUED, nextReviewAt: { lt: new Date() } },
      }),
      this.db.soaVersion.findFirst({
        where: { status: SoaStatus.ISSUED },
        orderBy: { issuedAt: 'desc' },
        include: { entries: { select: { controlCode: true, decision: true, implementation: true } } },
      }),
      readCatalogue(this.db),
      this.db.complianceDocumentControl.groupBy({
        by: ['controlCode'],
        where: { document: { status: { in: evidenceDocumentStatuses } } },
      }),
    ])
    const linkedCodes = new Set(documentLinks.map(link => link.controlCode))
    const snapshot = soa ? this.historicalSoa(soa.catalogueSnapshot) : null
    const snapshotCodes = new Set(snapshot?.controls.map(control => control.code))
    const entries = (soa?.entries || []).filter(entry => snapshotCodes.has(entry.controlCode))
    return {
      totalControls: controls.length,
      documentsIssued: issued,
      documentsByStatus: byStatus.map(row => ({ label: row.status, count: row._count._all })),
      reviewDue,
      soa: soa
        ? {
            version: soa.version,
            issuedAt: soa.issuedAt,
            totalControls: snapshot!.controls.length,
            applicable: entries.filter(entry => entry.decision === 'APPLICABLE').length,
            excluded: entries.filter(entry => entry.decision === 'EXCLUDED').length,
            implemented: entries.filter(entry => entry.implementation === 'IMPLEMENTED').length,
          }
        : null,
      linkedEvidence: controls.filter(control => control.evidenceSource || linkedCodes.has(control.code)).length,
    }
  }
}
