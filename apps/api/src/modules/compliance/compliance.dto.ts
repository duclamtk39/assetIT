import { Transform, Type } from 'class-transformer'
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDateString,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator'
import {
  ComplianceControlTheme,
  ComplianceDocumentStatus,
  ComplianceDocumentType,
  ControlImplementation,
  SoaDecision,
} from '@prisma/client'
import { normalizeControlCode, requiredControlTitle } from './control-catalogue'
import { normalizeEvidenceSource, type EvidenceSourceInput } from './evidence-source'

/** Annex A codes look like A.5.11 or A.8.34; the catalogue is the final authority on which exist. */
const CONTROL_CODE = /^[A-Z0-9][A-Z0-9._-]{0,79}$/
const Trim = () => Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))

const ControlTitle = () => Transform(({ value }) => (value === undefined ? value : requiredControlTitle(value)))

export class CreateControlDto {
  @Transform(({ value }) => (value === undefined ? value : normalizeControlCode(value)))
  @IsString()
  @Matches(/^[A-Z0-9][A-Z0-9._-]{0,79}$/)
  code!: string
  @IsEnum(ComplianceControlTheme) theme!: ComplianceControlTheme
  @ControlTitle() @IsString() @IsNotEmpty() @MaxLength(250) title!: string
  @ControlTitle() @IsString() @IsNotEmpty() @MaxLength(250) titleVi!: string
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? value : normalizeEvidenceSource(value)))
  evidenceSource?: EvidenceSourceInput | null
}

export class UpdateControlDto {
  @IsInt() @Min(1) @Max(2147483647) expectedRevision!: number
  @ValidateIf((_, value) => value !== undefined) @IsEnum(ComplianceControlTheme) theme?: ComplianceControlTheme
  @ValidateIf((_, value) => value !== undefined)
  @ControlTitle()
  @IsString()
  @IsNotEmpty()
  @MaxLength(250)
  title?: string
  @ValidateIf((_, value) => value !== undefined)
  @ControlTitle()
  @IsString()
  @IsNotEmpty()
  @MaxLength(250)
  titleVi?: string
  @IsOptional()
  @Transform(({ value }) => (value === undefined ? value : normalizeEvidenceSource(value)))
  evidenceSource?: EvidenceSourceInput | null
}

export class DeleteControlQuery {
  @Transform(({ value }) => (typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value))
  @IsInt()
  @Min(1)
  @Max(2147483647)
  expectedRevision!: number
}

export class ListControlEvidenceQuery {
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(21474836)
  page = 1

  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit = 20
}

export class ListDocumentsQuery {
  @IsOptional() @IsString() @MaxLength(200) search?: string
  @IsOptional() @IsEnum(ComplianceDocumentType) type?: ComplianceDocumentType
  @IsOptional() @IsEnum(ComplianceDocumentStatus) status?: ComplianceDocumentStatus
  @IsOptional() @Matches(CONTROL_CODE) controlCode?: string
  @IsOptional() @IsUUID() ownerId?: string
  /** Documents whose review date has passed, for the §7.5 review cadence. */
  @IsOptional() @Transform(({ value }) => value === 'true' || value === true) @IsBoolean() reviewDue?: boolean
  @Transform(({ value }) => Number(value || 1)) @IsInt() @Min(1) page = 1
  @Transform(({ value }) => Number(value || 20)) @IsInt() @Min(1) @Max(100) limit = 20
}

export class CreateDocumentDto {
  @Trim() @IsString() @IsNotEmpty() @MaxLength(60) documentCode!: string
  @Trim() @IsString() @IsNotEmpty() @MaxLength(250) title!: string
  @IsEnum(ComplianceDocumentType) type!: ComplianceDocumentType
  @Trim() @IsString() @IsNotEmpty() @MaxLength(20) version!: string
  @IsOptional() @IsString() @MaxLength(5000) summary?: string
  @IsUUID() ownerId!: string
  @IsOptional() @IsUUID() departmentId?: string
  @IsOptional() @IsDateString() issuedAt?: string
  @IsOptional() @IsDateString() effectiveFrom?: string
  @IsOptional() @IsDateString() nextReviewAt?: string
  @IsOptional() @IsUUID() supersedesId?: string
  @IsOptional() @IsArray() @ArrayMaxSize(1000) @Matches(CONTROL_CODE, { each: true }) controlCodes: string[] = []
}

export class UpdateDocumentDto {
  @ValidateIf((_, value) => value !== undefined) @Trim() @IsString() @IsNotEmpty() @MaxLength(250) title?: string
  @ValidateIf((_, value) => value !== undefined) @IsEnum(ComplianceDocumentType) type?: ComplianceDocumentType
  @ValidateIf((_, value) => value !== undefined) @Trim() @IsString() @IsNotEmpty() @MaxLength(20) version?: string
  @IsOptional() @IsString() @MaxLength(5000) summary?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsUUID() ownerId?: string
  @IsOptional() @IsUUID() departmentId?: string | null
  @IsOptional() @IsDateString({ strict: true }) issuedAt?: string | null
  @IsOptional() @IsDateString({ strict: true }) effectiveFrom?: string | null
  @IsOptional() @IsDateString({ strict: true }) nextReviewAt?: string | null
  @ValidateIf((_, value) => value !== undefined)
  @IsArray()
  @ArrayMaxSize(1000)
  @Matches(CONTROL_CODE, { each: true })
  controlCodes?: string[]

  @ValidateIf((body: UpdateDocumentDto, value) => body.controlCodes !== undefined || value !== undefined)
  @IsInt()
  @Min(1)
  @Max(2147483647)
  expectedControlLinksRevision?: number
}

export class IssueDocumentDto {
  @IsDateString() effectiveFrom!: string
  @IsOptional() @IsDateString() nextReviewAt?: string
  @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) note!: string
}

export class WithdrawDocumentDto {
  @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) reason!: string
}

export class CreateSoaVersionDto {
  @Trim() @IsString() @IsNotEmpty() @MaxLength(20) version!: string
  @Trim() @IsString() @IsNotEmpty() @MaxLength(20000) scope!: string
  @IsOptional() @IsString() @MaxLength(5000) note?: string
  /** Copy the decisions of the version currently in force instead of starting from nothing. */
  @IsOptional() @IsUUID() cloneFromId?: string
}

export class UpdateSoaVersionDto {
  @ValidateIf((_, value) => value !== undefined) @Trim() @IsString() @IsNotEmpty() @MaxLength(20) version?: string
  @ValidateIf((_, value) => value !== undefined) @Trim() @IsString() @IsNotEmpty() @MaxLength(20000) scope?: string
  @IsOptional() @IsString() @MaxLength(5000) note?: string | null
}

export class UpdateSoaEntryDto {
  @IsEnum(SoaDecision) decision!: SoaDecision
  @Trim() @IsString() @IsNotEmpty() @MaxLength(5000) justification!: string
  @ValidateIf((_, value) => value !== undefined) @IsEnum(ControlImplementation) implementation?: ControlImplementation
  @IsOptional() @IsString() @MaxLength(5000) implementationNote?: string
}

export class IssueSoaDto {
  @IsDateString() issuedAt!: string
  @Trim() @IsString() @IsNotEmpty() @MaxLength(2000) note!: string
}

export class UploadFileMetaDto {
  @IsOptional() @IsString() @MaxLength(500) note?: string
}

export class GrantComplianceAccessDto {
  @Type(() => Boolean) @IsBoolean() granted!: boolean
}
