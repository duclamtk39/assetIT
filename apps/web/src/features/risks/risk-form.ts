export interface RiskFormValues {
  assessmentId: string
  title: string
  category: string
  scenario: string
  threat: string
  vulnerability: string
  existingControls: string
  likelihood: number | string
  impact: number | string
  residualLikelihood: number | string
  residualImpact: number | string
  treatmentStrategy: string
  acceptanceRationale: string
  ownerId: string
  departmentId: string
  dueDate: string
  nextReviewAt: string
  /** Kept for callers of the original single-asset create form. */
  assetId?: string
  assetIds?: string[]
  incidentIds?: string[]
}

export interface AssessmentFormValues {
  title: string
  description: string
  scope: string
  methodology: string
  ownerId: string
  approverId: string
  departmentId: string
  startDate: string
  targetDate: string
  nextReviewAt: string
}

export interface ControlFormValues {
  title: string
  controlCode: string
  description: string
  framework: string
  status: string
  effectiveness: number | string
  evidence: string
}

export interface TreatmentFormValues {
  title: string
  description: string
  assigneeId: string
  dueDate: string
  status: string
  progress: number | string
  outcome: string
}

type Relation = { id: string }
type StoredRisk = {
  assessment: Relation
  owner: Relation
  department?: Relation | null
  title: string
  category: string
  scenario: string
  threat: string
  vulnerability: string
  existingControls?: string | null
  likelihood: number
  impact: number
  residualLikelihood?: number | null
  residualImpact?: number | null
  treatmentStrategy: string
  acceptanceRationale?: string | null
  dueDate?: string | null
  nextReviewAt?: string | null
  assets: Array<{ asset: Relation }>
  incidents: Array<{ incident: Relation }>
}
type StoredAssessment = {
  title: string
  description?: string | null
  scope: string
  methodology: string
  owner: Relation
  approver?: Relation | null
  department?: Relation | null
  startDate: string
  targetDate?: string | null
  nextReviewAt?: string | null
}
type StoredControl = {
  title: string
  controlCode?: string | null
  description?: string | null
  framework?: string | null
  status: string
  effectiveness?: number | null
  evidence?: string | null
}
type StoredTreatment = {
  title: string
  description?: string | null
  assignee: Relation
  dueDate: string
  status: string
  progress: number
  outcome?: string | null
}

const inputDate = (value?: string | null) => value?.slice(0, 10) || ''
const optional = (value: string | number) => (value === '' ? null : value)
const unique = (values: string[]) => [...new Set(values)]
const changed = (a: unknown, b: unknown) => JSON.stringify(a) !== JSON.stringify(b)
const requireText = (...values: string[]) => {
  if (values.some(value => !value?.trim())) throw new Error('Vui lòng nhập đủ trường bắt buộc.')
}
const percentage = (value: string | number) => {
  if (!Number.isInteger(Number(value)) || Number(value) < 0 || Number(value) > 100)
    throw new Error('Tỷ lệ phải là số nguyên từ 0 đến 100.')
}

function patch<T extends object>(current: T, initial: T, required: Array<keyof T>, nullable: Array<keyof T>) {
  const result: Record<string, unknown> = {}
  for (const key of required) {
    if (!changed(current[key], initial[key])) continue
    if (typeof current[key] === 'string' && !(current[key] as string).trim())
      throw new Error('Vui lòng nhập đủ trường bắt buộc.')
    result[String(key)] = current[key]
  }
  for (const key of nullable) {
    if (changed(current[key], initial[key])) result[String(key)] = optional(current[key] as string | number)
  }
  return result
}

export function loadRiskForm(risk: StoredRisk): RiskFormValues {
  return {
    assessmentId: risk.assessment.id,
    title: risk.title,
    category: risk.category,
    scenario: risk.scenario,
    threat: risk.threat,
    vulnerability: risk.vulnerability,
    existingControls: risk.existingControls || '',
    likelihood: risk.likelihood,
    impact: risk.impact,
    residualLikelihood: risk.residualLikelihood ?? '',
    residualImpact: risk.residualImpact ?? '',
    treatmentStrategy: risk.treatmentStrategy,
    acceptanceRationale: risk.acceptanceRationale || '',
    ownerId: risk.owner.id,
    departmentId: risk.department?.id || '',
    dueDate: inputDate(risk.dueDate),
    nextReviewAt: inputDate(risk.nextReviewAt),
    assetIds: risk.assets.map(link => link.asset.id),
    incidentIds: risk.incidents.map(link => link.incident.id),
  }
}

function numericRiskForm(form: RiskFormValues) {
  requireText(
    form.title,
    form.category,
    form.scenario,
    form.threat,
    form.vulnerability,
    form.ownerId,
    form.treatmentStrategy,
  )
  const scores = [
    form.likelihood,
    form.impact,
    ...[form.residualLikelihood, form.residualImpact].filter(value => value !== ''),
  ]
  if (scores.some(value => !Number.isInteger(Number(value)) || Number(value) < 1 || Number(value) > 5))
    throw new Error('Điểm rủi ro phải là số nguyên từ 1 đến 5.')
  if (Boolean(form.residualLikelihood) !== Boolean(form.residualImpact))
    throw new Error('Vui lòng nhập đủ cặp điểm rủi ro còn lại.')
  return {
    ...form,
    likelihood: Number(form.likelihood),
    impact: Number(form.impact),
    residualLikelihood: form.residualLikelihood === '' ? '' : Number(form.residualLikelihood),
    residualImpact: form.residualImpact === '' ? '' : Number(form.residualImpact),
  }
}

/** Translate both the original single-asset form and the plural link selectors. */
export function createRiskPayload(form: RiskFormValues) {
  const { assetId, assetIds, incidentIds, ...values } = numericRiskForm(form)
  return {
    ...values,
    existingControls: form.existingControls || undefined,
    residualLikelihood: form.residualLikelihood ? Number(form.residualLikelihood) : undefined,
    residualImpact: form.residualImpact ? Number(form.residualImpact) : undefined,
    acceptanceRationale: form.acceptanceRationale || undefined,
    departmentId: form.departmentId || undefined,
    dueDate: form.dueDate || undefined,
    nextReviewAt: form.nextReviewAt || undefined,
    assetIds: unique(assetIds ?? (assetId ? [assetId] : [])),
    incidentIds: unique(incidentIds ?? []),
  }
}

/** PATCH is a diff: untouched relations, dates and workflow fields stay on the server. */
export function updateRiskPayload(form: RiskFormValues, initial: RiskFormValues) {
  const current = numericRiskForm(form),
    before = numericRiskForm(initial)
  const result = patch(
    current,
    before,
    [
      'title',
      'category',
      'scenario',
      'threat',
      'vulnerability',
      'likelihood',
      'impact',
      'treatmentStrategy',
      'ownerId',
    ],
    [
      'existingControls',
      'residualLikelihood',
      'residualImpact',
      'acceptanceRationale',
      'departmentId',
      'dueDate',
      'nextReviewAt',
    ],
  )
  for (const key of ['assetIds', 'incidentIds'] as const) {
    const values = unique(form[key] ?? []),
      old = unique(initial[key] ?? [])
    if (changed([...values].sort(), [...old].sort())) result[key] = values
  }
  return result
}

export function loadAssessmentForm(assessment: StoredAssessment): AssessmentFormValues {
  return {
    title: assessment.title,
    description: assessment.description || '',
    scope: assessment.scope,
    methodology: assessment.methodology,
    ownerId: assessment.owner.id,
    approverId: assessment.approver?.id || '',
    departmentId: assessment.department?.id || '',
    startDate: inputDate(assessment.startDate),
    targetDate: inputDate(assessment.targetDate),
    nextReviewAt: inputDate(assessment.nextReviewAt),
  }
}

export function validateAssessmentForm(form: AssessmentFormValues) {
  requireText(form.title, form.scope, form.methodology, form.ownerId, form.startDate)
  if (form.ownerId && form.ownerId === form.approverId) throw new Error('Người phê duyệt phải độc lập với chủ sở hữu.')
  if (
    (form.targetDate && form.targetDate < form.startDate) ||
    (form.nextReviewAt && form.nextReviewAt < form.startDate)
  ) {
    throw new Error('Ngày hoàn thành và rà soát không được trước ngày bắt đầu.')
  }
}

export function createAssessmentPayload(form: AssessmentFormValues) {
  validateAssessmentForm(form)
  return {
    ...form,
    approverId: form.approverId || undefined,
    departmentId: form.departmentId || undefined,
    description: form.description || undefined,
    targetDate: form.targetDate || undefined,
    nextReviewAt: form.nextReviewAt || undefined,
  }
}

export function updateAssessmentPayload(form: AssessmentFormValues, initial: AssessmentFormValues) {
  validateAssessmentForm(form)
  return patch(
    form,
    initial,
    ['title', 'scope', 'methodology', 'ownerId', 'startDate'],
    ['description', 'approverId', 'departmentId', 'targetDate', 'nextReviewAt'],
  )
}

export function loadControlForm(control: StoredControl): ControlFormValues {
  return {
    title: control.title,
    controlCode: control.controlCode || '',
    description: control.description || '',
    framework: control.framework || '',
    status: control.status,
    effectiveness: control.effectiveness ?? '',
    evidence: control.evidence || '',
  }
}

export function createControlPayload(form: ControlFormValues) {
  requireText(form.title, form.status)
  if (form.effectiveness !== '') percentage(form.effectiveness)
  return {
    ...form,
    effectiveness: form.effectiveness === '' ? undefined : Number(form.effectiveness),
    controlCode: form.controlCode || undefined,
    description: form.description || undefined,
    framework: form.framework || undefined,
    evidence: form.evidence || undefined,
  }
}

export function updateControlPayload(form: ControlFormValues, initial: ControlFormValues) {
  createControlPayload(form)
  const numeric = (values: ControlFormValues) => ({
    ...values,
    effectiveness: values.effectiveness === '' ? '' : Number(values.effectiveness),
  })
  return patch(
    numeric(form),
    numeric(initial),
    ['title', 'status'],
    ['controlCode', 'description', 'framework', 'effectiveness', 'evidence'],
  )
}

export function loadTreatmentForm(treatment: StoredTreatment): TreatmentFormValues {
  return {
    title: treatment.title,
    description: treatment.description || '',
    assigneeId: treatment.assignee.id,
    dueDate: inputDate(treatment.dueDate),
    status: treatment.status,
    progress: treatment.progress,
    outcome: treatment.outcome || '',
  }
}

export function createTreatmentPayload(form: TreatmentFormValues) {
  requireText(form.title, form.assigneeId, form.dueDate)
  return {
    title: form.title,
    description: form.description || undefined,
    dueDate: form.dueDate,
    assigneeId: form.assigneeId,
  }
}

export function updateTreatmentPayload(form: TreatmentFormValues, initial: TreatmentFormValues, canReassign: boolean) {
  createTreatmentPayload(form)
  percentage(form.progress)
  if (form.status === 'COMPLETED' && !form.outcome.trim())
    throw new Error('Vui lòng ghi kết quả trước khi hoàn tất hành động.')
  const numeric = (values: TreatmentFormValues) => ({ ...values, progress: Number(values.progress) })
  return patch(
    numeric(form),
    numeric(initial),
    ['title', 'dueDate', 'status', 'progress', ...(canReassign ? ['assigneeId' as const] : [])],
    ['description', 'outcome'],
  )
}

/** Keep already-linked items selectable even when a lookup result only contains one page. */
export function mergeLinkedOptions<T extends { id: string }>(lookup: T[], linked: T[]): T[] {
  const options = new Map(lookup.map(item => [item.id, item]))
  for (const item of linked) if (!options.has(item.id)) options.set(item.id, item)
  return [...options.values()]
}
