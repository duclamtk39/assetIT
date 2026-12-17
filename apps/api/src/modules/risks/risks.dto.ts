import { Transform, Type } from 'class-transformer'
import {
  IsArray,
  IsDateString,
  IsEnum,
  IsIn,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Matches,
  Min,
  ValidateIf,
} from 'class-validator'
import {
  RiskAssessmentStatus,
  RiskControlStatus,
  RiskItemStatus,
  RiskReviewDecision,
  RiskSource,
  RiskTreatmentStatus,
  RiskTreatmentStrategy,
} from '@prisma/client'

export class ListRiskAssessmentsQuery {
  @IsOptional() @IsString() @MaxLength(200) search?: string
  @IsOptional() @IsEnum(RiskAssessmentStatus) status?: RiskAssessmentStatus
  @IsOptional() @IsUUID() departmentId?: string
  @Transform(({ value }) => Number(value || 1)) @IsInt() @Min(1) page = 1
  @Transform(({ value }) => Number(value || 20)) @IsInt() @Min(1) @Max(100) limit = 20
}

export class ListRisksQuery {
  @IsOptional() @IsString() @MaxLength(200) search?: string
  @IsOptional() @IsEnum(RiskItemStatus) status?: RiskItemStatus
  /** Several statuses at once, so a process stage can filter exactly the set it counted. */
  @IsOptional()
  @Transform(({ value }) =>
    String(value || '')
      .split(',')
      .filter(Boolean),
  )
  @IsArray()
  @IsEnum(RiskItemStatus, { each: true })
  statuses?: RiskItemStatus[]
  @IsOptional() @IsIn(['LOW', 'MEDIUM', 'HIGH', 'CRITICAL']) level?: 'LOW' | 'MEDIUM' | 'HIGH' | 'CRITICAL'
  @IsOptional() @IsUUID() assessmentId?: string
  @IsOptional() @IsUUID() departmentId?: string
  @IsOptional() @IsUUID() ownerId?: string
  /** Matrix cell filter. `basis` says which of the two grids the cell was read from. */
  @IsOptional() @IsIn(['INHERENT', 'RESIDUAL']) basis?: 'INHERENT' | 'RESIDUAL'
  @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(5) likelihood?: number
  @IsOptional() @Transform(({ value }) => Number(value)) @IsInt() @Min(1) @Max(5) impact?: number
  @Transform(({ value }) => Number(value || 1)) @IsInt() @Min(1) page = 1
  @Transform(({ value }) => Number(value || 20)) @IsInt() @Min(1) @Max(100) limit = 20
}

export class CreateRiskAssessmentDto {
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title!: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(20000) scope!: string
  @ValidateIf((_, value) => value !== undefined) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(80) methodology =
    'ISO_27005_NIST_800_30'
  @IsUUID() ownerId!: string
  @IsOptional() @IsUUID() approverId?: string
  @IsOptional() @IsUUID() departmentId?: string
  @IsDateString() startDate!: string
  @IsOptional() @IsDateString() targetDate?: string
  @IsOptional() @IsDateString() nextReviewAt?: string
}

export class UpdateRiskAssessmentDto {
  @ValidateIf((_, value) => value !== undefined) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title?: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string | null
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(20000)
  scope?: string
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(80)
  methodology?: string
  @ValidateIf((_, value) => value !== undefined) @IsUUID() ownerId?: string
  @IsOptional() @IsUUID() approverId?: string | null
  @IsOptional() @IsUUID() departmentId?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsDateString({ strict: true }) startDate?: string
  @IsOptional() @IsDateString({ strict: true }) targetDate?: string | null
  @IsOptional() @IsDateString({ strict: true }) nextReviewAt?: string | null
}

export class CreateRiskItemDto {
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title!: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(100) category!: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10000) scenario!: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10000) threat!: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10000) vulnerability!: string
  @IsOptional() @IsString() @MaxLength(10000) existingControls?: string
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskSource) source: RiskSource = RiskSource.MANUAL
  @Type(() => Number) @IsInt() @Min(1) @Max(5) likelihood!: number
  @Type(() => Number) @IsInt() @Min(1) @Max(5) impact!: number
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) residualLikelihood?: number
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) residualImpact?: number
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(RiskTreatmentStrategy)
  treatmentStrategy: RiskTreatmentStrategy = RiskTreatmentStrategy.MITIGATE
  @IsOptional() @IsString() @MaxLength(10000) acceptanceRationale?: string
  @IsUUID() ownerId!: string
  @IsOptional() @IsUUID() departmentId?: string
  @IsOptional() @IsDateString() dueDate?: string
  @IsOptional() @IsDateString() nextReviewAt?: string
  @ValidateIf((_, value) => value !== undefined) @IsArray() @IsUUID('4', { each: true }) assetIds: string[] = []
  @ValidateIf((_, value) => value !== undefined) @IsArray() @IsUUID('4', { each: true }) incidentIds: string[] = []
}

export class UpdateRiskItemDto {
  @ValidateIf((_, value) => value !== undefined) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title?: string
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(100)
  category?: string
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(10000)
  scenario?: string
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(10000)
  threat?: string
  @ValidateIf((_, value) => value !== undefined)
  @IsString()
  @IsNotEmpty()
  @Matches(/\S/)
  @MaxLength(10000)
  vulnerability?: string
  @IsOptional() @IsString() @MaxLength(10000) existingControls?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskSource) source?: RiskSource
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskItemStatus) status?: RiskItemStatus
  @ValidateIf((_, value) => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(5) likelihood?: number
  @ValidateIf((_, value) => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(5) impact?: number
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) residualLikelihood?: number | null
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(5) residualImpact?: number | null
  @ValidateIf((_, value) => value !== undefined)
  @IsEnum(RiskTreatmentStrategy)
  treatmentStrategy?: RiskTreatmentStrategy
  @IsOptional() @IsString() @MaxLength(10000) acceptanceRationale?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsUUID() ownerId?: string
  @IsOptional() @IsUUID() departmentId?: string | null
  @IsOptional() @IsDateString({ strict: true }) dueDate?: string | null
  @IsOptional() @IsDateString({ strict: true }) nextReviewAt?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsArray() @IsUUID('4', { each: true }) assetIds?: string[]
  @ValidateIf((_, value) => value !== undefined) @IsArray() @IsUUID('4', { each: true }) incidentIds?: string[]
}

export class CreateRiskControlDto {
  @IsOptional() @IsString() @MaxLength(80) controlCode?: string
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title!: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string
  @IsOptional() @IsString() @MaxLength(100) framework?: string
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskControlStatus) status: RiskControlStatus =
    RiskControlStatus.PLANNED
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) effectiveness?: number
  @IsOptional() @IsString() @MaxLength(10000) evidence?: string
}

export class UpdateRiskControlDto {
  @IsOptional() @IsString() @MaxLength(80) controlCode?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title?: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string | null
  @IsOptional() @IsString() @MaxLength(100) framework?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskControlStatus) status?: RiskControlStatus
  @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(100) effectiveness?: number | null
  @IsOptional() @IsString() @MaxLength(10000) evidence?: string | null
}

export class CreateRiskTreatmentDto {
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title!: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string
  @IsUUID() assigneeId!: string
  @IsDateString() dueDate!: string
}

export class UpdateRiskTreatmentDto {
  @ValidateIf((_, value) => value !== undefined) @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(250) title?: string
  @IsOptional() @IsString() @MaxLength(10000) description?: string | null
  @ValidateIf((_, value) => value !== undefined) @IsUUID() assigneeId?: string
  @ValidateIf((_, value) => value !== undefined) @IsDateString({ strict: true }) dueDate?: string
  @ValidateIf((_, value) => value !== undefined) @IsEnum(RiskTreatmentStatus) status?: RiskTreatmentStatus
  @ValidateIf((_, value) => value !== undefined) @Type(() => Number) @IsInt() @Min(0) @Max(100) progress?: number
  @IsOptional() @IsString() @MaxLength(10000) outcome?: string | null
}

export class ReviewRiskDto {
  @IsEnum(RiskReviewDecision) decision!: RiskReviewDecision
  @IsString() @IsNotEmpty() @Matches(/\S/) @MaxLength(10000) note!: string
}
