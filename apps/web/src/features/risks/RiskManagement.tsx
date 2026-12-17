import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  AlertTriangle,
  BarChart3,
  ChevronRight,
  ClipboardCheck,
  FileCheck2,
  Plus,
  Search,
  ShieldAlert,
  ShieldCheck,
  Target,
  X,
} from 'lucide-react'
import type { Asset } from '../../types'
import { api, ApiError } from '../../services/api-client'

import type {
  Assessment,
  Control,
  Criteria,
  Level,
  LinkOption,
  Lookup,
  MatrixCell,
  Risk,
  RiskStatus,
  Summary,
  Treatment,
} from './risk-types'
import {
  AssessmentDetail,
  ControlModal,
  DeleteDialog,
  RecordActions,
  TreatmentModal,
  type DeleteTarget,
} from './risk-record-dialogs'
import {
  decorateDemoAssessment,
  decorateDemoRisk,
  demoRiskStatusAfterTreatments,
  mergeDemoTreatment,
} from './risk-demo'

import { assessmentLabels, cellLevel, date, levelLabels, statusLabels, strategyLabels } from './risk-display'
import { AssessmentModal, RiskModal } from './risk-modals'
import { RiskDetail } from './risk-detail'
import { riskDemoStore } from './risk-demo-store'

const emptyMatrix = (): MatrixCell[] =>
  Array.from({ length: 25 }, (_, i) => ({ impact: 5 - Math.floor(i / 5), likelihood: (i % 5) + 1, count: 0 }))
const emptySummary: Summary = {
  totalOpen: 0,
  critical: 0,
  high: 0,
  overdue: 0,
  reviewDue: 0,
  treatments: 0,
  byCategory: [],
  byLevel: [],
  byStatus: [],
  residualMissing: 0,
  matrix: emptyMatrix(),
  residualMatrix: emptyMatrix(),
}
const apiMessage = (error: unknown) =>
  error instanceof ApiError ? error.message : 'Không thể kết nối dịch vụ đánh giá rủi ro.'
/**
 * Demo-only sample of what the server serves at /risk-assessments/criteria, kept beside the other
 * demo fixtures. The authoritative definition lives in the API; nothing here is used in production.
 */
const demoCriteria: Criteria = {
  methodology: 'ISO/IEC 27005:2022 · ISO/IEC 27001:2022 · NIST SP 800-30 Rev.1',
  likelihoodScale: [
    { value: 1, label: 'Hiếm', definition: 'Trên 5 năm một lần.' },
    { value: 2, label: 'Khó xảy ra', definition: 'Khoảng 2–5 năm một lần.' },
    { value: 3, label: 'Có thể xảy ra', definition: 'Khoảng 1–2 năm một lần.' },
    { value: 4, label: 'Nhiều khả năng', definition: 'Vài lần mỗi năm.' },
    { value: 5, label: 'Gần như chắc chắn', definition: 'Hằng tháng hoặc thường xuyên hơn.' },
  ],
  impactScale: [1, 2, 3, 4, 5].map(value => ({
    value,
    label: ['Không đáng kể', 'Nhẹ', 'Trung bình', 'Nghiêm trọng', 'Thảm khốc'][value - 1],
    definition: 'Xem tiêu chí đầy đủ do máy chủ cung cấp.',
    dimensions: { 'Tài chính': '—', 'Gián đoạn dịch vụ': '—', 'Dữ liệu': '—', 'Tuân thủ pháp lý': '—', 'Uy tín': '—' },
  })),
  impactDimensions: ['Tài chính', 'Gián đoạn dịch vụ', 'Dữ liệu', 'Tuân thủ pháp lý', 'Uy tín'],
  matrix: (
    [
      [5, ['HIGH', 'HIGH', 'CRITICAL', 'CRITICAL', 'CRITICAL']],
      [4, ['MEDIUM', 'HIGH', 'HIGH', 'CRITICAL', 'CRITICAL']],
      [3, ['LOW', 'MEDIUM', 'MEDIUM', 'HIGH', 'HIGH']],
      [2, ['LOW', 'LOW', 'MEDIUM', 'MEDIUM', 'HIGH']],
      [1, ['LOW', 'LOW', 'LOW', 'LOW', 'MEDIUM']],
    ] as Array<[number, Level[]]>
  ).flatMap(([impact, row]) => row.map((level, index) => ({ impact, likelihood: index + 1, level }))),
  acceptanceCriteria: [
    {
      level: 'LOW',
      label: 'Thấp',
      treatmentRequired: false,
      acceptable: true,
      approver: 'Chủ sở hữu rủi ro',
      reviewMonths: 12,
      rule: 'Chấp nhận và theo dõi định kỳ.',
    },
    {
      level: 'MEDIUM',
      label: 'Trung bình',
      treatmentRequired: false,
      acceptable: true,
      approver: 'Trưởng đơn vị hoặc Quản trị viên',
      reviewMonths: 6,
      rule: 'Xử lý khi chi phí hợp lý, nếu chấp nhận phải ghi rõ lý do.',
    },
    {
      level: 'HIGH',
      label: 'Cao',
      treatmentRequired: true,
      acceptable: true,
      approver: 'Quản trị viên',
      reviewMonths: 3,
      rule: 'Bắt buộc có kế hoạch xử lý và phê duyệt độc lập.',
    },
    {
      level: 'CRITICAL',
      label: 'Nghiêm trọng',
      treatmentRequired: true,
      acceptable: false,
      approver: 'Không được chấp nhận',
      reviewMonths: 1,
      rule: 'Phải đưa rủi ro còn lại xuống Cao trở xuống trước khi phê duyệt.',
    },
  ],
  processSteps: [
    { key: 'CONTEXT', name: 'Thiết lập bối cảnh', clause: 'ISO 27005 §5', summary: 'Phạm vi và tiêu chí rủi ro.' },
    {
      key: 'IDENTIFICATION',
      name: 'Nhận diện rủi ro',
      clause: 'ISO 27005 §7.2',
      summary: 'Tài sản, đe dọa, điểm yếu.',
    },
    {
      key: 'ANALYSIS',
      name: 'Phân tích rủi ro',
      clause: 'ISO 27005 §7.3',
      summary: 'Xác suất, ảnh hưởng, mức vốn có.',
    },
    { key: 'EVALUATION', name: 'Định giá rủi ro', clause: 'ISO 27005 §7.4', summary: 'So với tiêu chí chấp nhận.' },
    { key: 'TREATMENT', name: 'Xử lý rủi ro', clause: 'ISO 27005 §8', summary: 'Kiểm soát và kế hoạch xử lý.' },
    { key: 'ACCEPTANCE', name: 'Chấp nhận rủi ro còn lại', clause: 'ISO 27001 §8.3', summary: 'Phê duyệt độc lập.' },
    { key: 'MONITORING', name: 'Theo dõi và rà soát', clause: 'ISO 27005 §10', summary: 'Rà soát định kỳ.' },
  ],
}

function summarize(items: Risk[]): Summary {
  const open = items.filter(item => !['ACCEPTED', 'CLOSED'].includes(item.status)),
    now = new Date()
  const by = (values: string[]) =>
    Object.entries(
      values.reduce(
        (acc, value) => {
          acc[value] = (acc[value] || 0) + 1
          return acc
        },
        {} as Record<string, number>,
      ),
    )
      .map(([label, count]) => ({ label, count }))
      .sort((a, b) => b.count - a.count)
  return {
    totalOpen: open.length,
    critical: open.filter(item => (item.residualLevel || item.inherentLevel) === 'CRITICAL').length,
    high: open.filter(item => (item.residualLevel || item.inherentLevel) === 'HIGH').length,
    overdue: open.filter(item => item.dueDate && new Date(item.dueDate) < now).length,
    reviewDue: open.filter(item => item.nextReviewAt && new Date(item.nextReviewAt) < now).length,
    treatments: open.filter(item => ['TREATMENT_PLANNED', 'TREATING'].includes(item.status)).length,
    byCategory: by(open.map(item => item.category)),
    byLevel: by(open.map(item => item.residualLevel || item.inherentLevel)),
    byStatus: by(open.map(item => item.status)),
    residualMissing: open.filter(item => item.status !== 'IDENTIFIED' && !item.residualLevel).length,
    matrix: grid(open, item => [item.likelihood, item.impact]),
    residualMatrix: grid(open, item => [item.residualLikelihood, item.residualImpact]),
  }
}

const grid = (items: Risk[], pick: (item: Risk) => [number | undefined, number | undefined]): MatrixCell[] =>
  Array.from({ length: 25 }, (_, i) => {
    const impact = 5 - Math.floor(i / 5),
      likelihood = (i % 5) + 1
    return {
      impact,
      likelihood,
      count: items.filter(item => {
        const [itemLikelihood, itemImpact] = pick(item)
        return itemLikelihood === likelihood && itemImpact === impact
      }).length,
    }
  })

export function RiskManagement({ assets, demoMode }: { assets: Asset[]; demoMode: boolean; currentUserName: string }) {
  const [initialDemo] = useState(() => (demoMode ? riskDemoStore.getState() : undefined))
  const [summary, setSummary] = useState<Summary>(() => (initialDemo ? summarize(initialDemo.risks) : emptySummary))
  const [risks, setRisks] = useState<Risk[]>(() => initialDemo?.risks.map(decorateDemoRisk) || [])
  const [assessments, setAssessments] = useState<Assessment[]>(
    () => initialDemo?.assessments.map(item => decorateDemoAssessment(item, initialDemo.risks)) || [],
  )
  const [operators, setOperators] = useState<Lookup[]>(
    demoMode
      ? [
          { id: 'admin-1', fullName: 'Quản trị viên', role: 'ADMIN' },
          { id: 'it-1', fullName: 'Trần Đức Long', role: 'IT' },
        ]
      : [],
  )
  const [departments, setDepartments] = useState<Lookup[]>(demoMode ? [{ id: 'd-it', name: 'IT' }] : [])
  const [criteria, setCriteria] = useState<Criteria | undefined>(demoMode ? demoCriteria : undefined)
  const [tab, setTab] = useState<'register' | 'assessments'>('register')
  const [basis, setBasis] = useState<'INHERENT' | 'RESIDUAL'>('INHERENT')
  const [cell, setCell] = useState<{ likelihood: number; impact: number }>()
  const [showCriteria, setShowCriteria] = useState(false)
  const [query, setQuery] = useState(''),
    [level, setLevel] = useState(''),
    [status, setStatus] = useState('')
  const [selected, setSelected] = useState<Risk>(),
    [selectedAssessment, setSelectedAssessment] = useState<Assessment>()
  const [creatingRisk, setCreatingRisk] = useState(false),
    [creatingAssessment, setCreatingAssessment] = useState(false)
  const [editingRisk, setEditingRisk] = useState<Risk>(),
    [editingAssessment, setEditingAssessment] = useState<Assessment>()
  const [childDialog, setChildDialog] = useState<
    | { kind: 'control'; riskId: string; record?: Control }
    | { kind: 'treatment'; riskId: string; record?: Treatment; complete?: boolean }
  >()
  const [deleteTarget, setDeleteTarget] = useState<DeleteTarget>()
  const [incidents, setIncidents] = useState<LinkOption[]>(
    demoMode
      ? [
          { id: 'demo-incident-1', label: 'SC-DEMO-0001 · Gián đoạn kết nối Internet' },
          { id: 'demo-incident-2', label: 'SC-DEMO-0002 · Cảnh báo mã độc' },
        ]
      : [],
  )
  const [detailLoading, setDetailLoading] = useState(false)
  const detailRequest = useRef(0),
    listRequest = useRef(0),
    detailBusy = useRef(false)
  const [loading, setLoading] = useState(false),
    [error, setError] = useState('')

  const loadLookups = useCallback(async () => {
    if (demoMode) return
    try {
      const [users, deps, incidentResult] = await Promise.all([
        api.get<Lookup[]>('/risk-assessments/operators'),
        api.get<Lookup[]>('/departments'),
        api.get<{ data: Array<{ id: string; incidentNo: string; title: string }> }>('/incidents?limit=100'),
      ])
      setOperators(users)
      setDepartments(deps)
      setIncidents(incidentResult.data.map(item => ({ id: item.id, label: `${item.incidentNo} · ${item.title}` })))
    } catch (reason) {
      setError(apiMessage(reason))
    }
  }, [demoMode])
  const load = useCallback(async () => {
    if (demoMode) return
    const request = ++listRequest.current
    setLoading(true)
    setError('')
    try {
      const params = new URLSearchParams({ page: '1', limit: '100' })
      if (query) params.set('search', query)
      if (level) params.set('level', level)
      // A stage may filter several statuses at once; the API takes them as `statuses`.
      if (status) params.set(status.includes(',') ? 'statuses' : 'status', status)
      if (cell) {
        params.set('basis', basis)
        params.set('likelihood', String(cell.likelihood))
        params.set('impact', String(cell.impact))
      }
      const [stats, riskResult, assessmentResult] = await Promise.all([
        api.get<Summary>('/risk-assessments/summary'),
        api.get<{ data: Risk[] }>(`/risk-assessments/risks?${params}`),
        api.get<{ data: Assessment[] }>('/risk-assessments?limit=100'),
      ])
      if (request !== listRequest.current) return
      setSummary(stats)
      setRisks(riskResult.data)
      setAssessments(assessmentResult.data)
    } catch (reason) {
      if (request === listRequest.current) setError(apiMessage(reason))
    } finally {
      if (request === listRequest.current) setLoading(false)
    }
  }, [demoMode, query, level, status, cell, basis])
  useEffect(() => {
    const timer = setTimeout(() => void load(), query ? 250 : 0)
    return () => clearTimeout(timer)
  }, [load, query])
  useEffect(() => {
    if (demoMode) return
    void loadLookups()
    void api
      .get<Criteria>('/risk-assessments/criteria')
      .then(setCriteria)
      .catch(() => undefined)
  }, [demoMode, loadLookups])
  const shown = useMemo(
    () =>
      demoMode
        ? risks.filter(
            item =>
              (!query ||
                `${item.riskNo} ${item.title} ${item.category} ${item.threat} ${item.vulnerability}`
                  .toLowerCase()
                  .includes(query.toLowerCase())) &&
              (!level || (item.residualLevel || item.inherentLevel) === level) &&
              (!status || status.split(',').includes(item.status)) &&
              (!cell ||
                (basis === 'RESIDUAL'
                  ? item.residualLikelihood === cell.likelihood && item.residualImpact === cell.impact
                  : item.likelihood === cell.likelihood && item.impact === cell.impact)),
          )
        : risks,
    [demoMode, risks, query, level, status, cell, basis],
  )

  const syncDemo = (nextRisks: Risk[], nextAssessments = assessments) => {
    const decorated = nextRisks.map(item => {
      const parent = nextAssessments.find(assessment => assessment.id === item.assessment.id) || item.assessment
      return decorateDemoRisk({
        ...item,
        assessment: { id: parent.id, assessmentNo: parent.assessmentNo, title: parent.title, status: parent.status },
      })
    })
    const parents = nextAssessments.map(item => decorateDemoAssessment(item, decorated))
    riskDemoStore.setState({ risks: decorated, assessments: parents })
    setRisks(decorated)
    setAssessments(parents)
    setSummary(summarize(decorated))
    setSelected(current => (current ? decorated.find(item => item.id === current.id) : current))
    setSelectedAssessment(current => (current ? parents.find(item => item.id === current.id) : current))
  }
  const fetchRisk = async (id: string) => {
    if (!demoMode) return api.get<Risk>(`/risk-assessments/risks/${id}`)
    const item = risks.find(risk => risk.id === id)
    if (!item) throw new Error('Không tìm thấy rủi ro.')
    return decorateDemoRisk(item)
  }
  const fetchAssessment = async (id: string) => {
    if (!demoMode) return api.get<Assessment>(`/risk-assessments/${id}`)
    const item = assessments.find(assessment => assessment.id === id)
    if (!item) throw new Error('Không tìm thấy đợt đánh giá.')
    return decorateDemoAssessment(item, risks)
  }
  const refresh = async (riskId?: string, assessmentId?: string) => {
    await Promise.all([load(), loadLookups()])
    try {
      if (riskId) setSelected(await fetchRisk(riskId))
      if (assessmentId || selectedAssessment)
        setSelectedAssessment(await fetchAssessment(assessmentId || selectedAssessment!.id))
    } catch (reason) {
      setError(`Đã lưu thay đổi. Không thể tải lại chi tiết: ${apiMessage(reason)}`)
    }
  }
  const detailAction = async (action: () => Promise<void>) => {
    if (detailBusy.current) return
    detailBusy.current = true
    const request = ++detailRequest.current
    setDetailLoading(true)
    setError('')
    try {
      await action()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : apiMessage(reason))
    } finally {
      if (request === detailRequest.current) {
        detailBusy.current = false
        setDetailLoading(false)
      }
    }
  }
  const openDetail = (item: Risk) =>
    detailAction(async () => {
      setSelected(await fetchRisk(item.id))
    })
  const openAssessment = (item: Assessment) =>
    detailAction(async () => {
      setSelectedAssessment(await fetchAssessment(item.id))
    })
  const editRisk = (item: Risk) =>
    detailAction(async () => {
      const fresh = await fetchRisk(item.id)
      setSelected(fresh)
      if (!fresh.permissions?.canEdit)
        throw new Error(fresh.permissions?.editReason || 'Bạn không có quyền sửa rủi ro.')
      setEditingRisk(fresh)
    })
  const editAssessment = (item: Assessment) =>
    detailAction(async () => {
      const fresh = await fetchAssessment(item.id)
      setSelectedAssessment(fresh)
      if (!fresh.permissions?.canEdit)
        throw new Error(fresh.permissions?.editReason || 'Bạn không có quyền sửa đợt đánh giá.')
      setEditingAssessment(fresh)
    })
  const openChild = (kind: 'control' | 'treatment', item: Risk, recordId?: string, complete?: boolean) =>
    detailAction(async () => {
      const fresh = await fetchRisk(item.id)
      setSelected(fresh)
      if (kind === 'control') {
        const record = recordId ? fresh.controls.find(control => control.id === recordId) : undefined
        if (recordId && !record) throw new Error('Biện pháp kiểm soát không còn tồn tại.')
        if (!(record ? record.permissions?.canEdit : fresh.permissions?.canEdit))
          throw new Error(
            record?.permissions?.editReason || fresh.permissions?.editReason || 'Bạn không có quyền sửa kiểm soát.',
          )
        setChildDialog({ kind, riskId: fresh.id, record })
      } else {
        const record = recordId ? fresh.treatments.find(treatment => treatment.id === recordId) : undefined
        if (recordId && !record) throw new Error('Hành động không còn tồn tại.')
        if (!(record ? record.permissions?.canEdit : fresh.permissions?.canEdit))
          throw new Error(
            record?.permissions?.editReason || fresh.permissions?.editReason || 'Bạn không có quyền sửa hành động.',
          )
        setChildDialog({ kind, riskId: fresh.id, record, complete })
      }
    })
  const prepareDelete = (target: DeleteTarget) =>
    detailAction(async () => {
      let fresh: DeleteTarget
      if (target.kind === 'assessment') fresh = { kind: 'assessment', record: await fetchAssessment(target.record.id) }
      else {
        const risk = await fetchRisk(target.kind === 'risk' ? target.record.id : target.riskId)
        setSelected(risk)
        if (target.kind === 'risk') fresh = { kind: 'risk', record: risk }
        else if (target.kind === 'control') {
          const record = risk.controls.find(item => item.id === target.record.id)
          if (!record) throw new Error('Biện pháp kiểm soát không còn tồn tại.')
          fresh = { kind: 'control', record, riskId: risk.id }
        } else {
          const record = risk.treatments.find(item => item.id === target.record.id)
          if (!record) throw new Error('Hành động không còn tồn tại.')
          fresh = { kind: 'treatment', record, riskId: risk.id }
        }
      }
      setDeleteTarget(fresh)
    })
  const reviewRisk = async (id: string, decision: 'ACCEPT_RESIDUAL' | 'CLOSE', note: string) => {
    if (demoMode) throw new Error('Chế độ demo không ghi nhận phê duyệt.')
    await api.post(`/risk-assessments/risks/${id}/reviews`, { decision, note })
    await refresh(id)
  }
  const reviewAssessment = async (id: string, decision: 'SUBMIT' | 'APPROVE' | 'RETURN_FOR_CHANGES', note: string) => {
    if (demoMode) throw new Error('Chế độ demo không ghi nhận phê duyệt.')
    await api.post(`/risk-assessments/${id}/reviews`, { decision, note })
    await refresh(undefined, id)
  }
  const saveAssessment = async (body: any) => {
    if (demoMode) {
      if (editingAssessment && !decorateDemoAssessment(editingAssessment, risks).permissions?.canEdit)
        throw new Error('Đợt đánh giá không còn được sửa.')
      const current = editingAssessment
      const created: Assessment = {
        ...current,
        ...body,
        id: current?.id || `assessment-${Date.now()}`,
        assessmentNo: current?.assessmentNo || `DGRR-DEMO-${Date.now()}`,
        status: current?.status || 'DRAFT',
        owner: body.ownerId === undefined ? current?.owner : operators.find(item => item.id === body.ownerId),
        approver:
          body.approverId === undefined ? current?.approver : operators.find(item => item.id === body.approverId),
        department:
          body.departmentId === undefined
            ? current?.department
            : departments.find(item => item.id === body.departmentId),
        reviews: current?.reviews || [],
      }
      syncDemo(
        risks,
        current ? assessments.map(item => (item.id === current.id ? created : item)) : [created, ...assessments],
      )
    } else {
      if (editingAssessment) {
        if (Object.keys(body).length) await api.patch(`/risk-assessments/${editingAssessment.id}`, body)
        await refresh(undefined, editingAssessment.id)
      } else {
        await api.post('/risk-assessments', body)
        await refresh()
      }
    }
    setEditingAssessment(undefined)
    setCreatingAssessment(false)
  }
  const saveRisk = async (body: any) => {
    if (demoMode) {
      const current = editingRisk
      if (current && !decorateDemoRisk(current).permissions?.canEdit) throw new Error('Rủi ro không còn được sửa.')
      const parent = assessments.find(item => item.id === (current?.assessment.id || body.assessmentId))!
      if (!current && !parent.permissions?.canManageRisks)
        throw new Error('Đợt đánh giá đang khóa việc quản lý rủi ro.')
      const values = { ...current, ...body }
      const linkedAssets =
        body.assetIds === undefined
          ? current?.assets || []
          : body.assetIds.map((id: string) => {
              const previous = current?.assets.find(link => link.asset.id === id)
              const item = assets.find(asset => (asset.apiId || String(asset.id)) === id)
              return previous || { asset: { id, assetTag: item?.code || id, name: item?.name || id } }
            })
      const linkedIncidents =
        body.incidentIds === undefined
          ? current?.incidents || []
          : body.incidentIds.map(
              (id: string) =>
                current?.incidents.find(link => link.incident.id === id) || {
                  incident: {
                    id,
                    incidentNo: id,
                    title: incidents.find(item => item.id === id)?.label || id,
                    status: 'OPEN',
                  },
                },
            )
      const created: Risk = {
        ...values,
        id: current?.id || `risk-${Date.now()}`,
        riskNo: current?.riskNo || `RR-DEMO-${Date.now()}`,
        status: current?.status || 'IDENTIFIED',
        inherentScore: values.likelihood * values.impact,
        inherentLevel: cellLevel(criteria, values.likelihood, values.impact) || 'LOW',
        residualScore:
          values.residualLikelihood && values.residualImpact
            ? values.residualLikelihood * values.residualImpact
            : undefined,
        residualLevel:
          values.residualLikelihood && values.residualImpact
            ? cellLevel(criteria, values.residualLikelihood, values.residualImpact)
            : undefined,
        owner: body.ownerId === undefined ? current?.owner : operators.find(item => item.id === body.ownerId),
        department:
          body.departmentId === undefined
            ? current?.department
            : departments.find(item => item.id === body.departmentId),
        assessment: parent,
        assets: linkedAssets,
        incidents: linkedIncidents,
        controls: current?.controls || [],
        treatments: current?.treatments || [],
        reviews: current?.reviews || [],
      }
      syncDemo(current ? risks.map(item => (item.id === current.id ? created : item)) : [created, ...risks])
    } else {
      if (editingRisk) {
        if (Object.keys(body).length) await api.patch(`/risk-assessments/risks/${editingRisk.id}`, body)
        await refresh(editingRisk.id)
      } else {
        const { assessmentId, ...payload } = body
        await api.post(`/risk-assessments/${assessmentId}/risks`, payload)
        await refresh()
      }
    }
    setEditingRisk(undefined)
    setCreatingRisk(false)
  }
  const saveChild = async (body: any) => {
    if (!childDialog) return
    const { kind, riskId, record } = childDialog
    if (demoMode) {
      const risk = decorateDemoRisk(risks.find(item => item.id === riskId)!)
      if (!(record ? record.permissions?.canEdit : risk.permissions?.canEdit))
        throw new Error('Không được sửa hồ sơ trong trạng thái này.')
      let updated: Risk
      if (kind === 'control') {
        const control: Control = { ...record, ...body, id: record?.id || `control-${Date.now()}` }
        updated = {
          ...risk,
          controls: record
            ? risk.controls.map(item => (item.id === record.id ? control : item))
            : [...risk.controls, control],
        }
      } else {
        const treatment: Treatment = {
          ...record,
          ...body,
          ...mergeDemoTreatment(record as Treatment | undefined, body, new Date().toISOString()),
          id: record?.id || `treatment-${Date.now()}`,
          assignee:
            body.assigneeId === undefined
              ? (record as Treatment | undefined)?.assignee
              : operators.find(item => item.id === body.assigneeId),
        }
        const treatments = record
          ? risk.treatments.map(item => (item.id === record.id ? treatment : item))
          : [...risk.treatments, treatment]
        const workflowChanged = !record || Object.hasOwn(body, 'status') || Object.hasOwn(body, 'progress')
        updated = {
          ...risk,
          treatments,
          status: workflowChanged ? demoRiskStatusAfterTreatments(risk.status, treatments) : risk.status,
        }
      }
      syncDemo(risks.map(item => (item.id === riskId ? updated : item)))
    } else {
      if (record) {
        if (Object.keys(body).length)
          await api.patch(`/risk-assessments/${kind === 'control' ? 'controls' : 'treatments'}/${record.id}`, body)
      } else await api.post(`/risk-assessments/risks/${riskId}/${kind === 'control' ? 'controls' : 'treatments'}`, body)
      await refresh(riskId)
    }
  }
  const deleteRecord = async (target: DeleteTarget) => {
    if (demoMode) {
      if (target.kind === 'assessment') {
        const record = await fetchAssessment(target.record.id)
        if (!record.permissions?.canDelete) throw new Error(record.permissions?.deleteReason || 'Không thể xóa đợt.')
        syncDemo(
          risks,
          assessments.filter(item => item.id !== record.id),
        )
      } else {
        const risk = await fetchRisk(target.kind === 'risk' ? target.record.id : target.riskId)
        const record =
          target.kind === 'risk'
            ? risk
            : target.kind === 'control'
              ? risk.controls.find(item => item.id === target.record.id)
              : risk.treatments.find(item => item.id === target.record.id)
        if (!record?.permissions?.canDelete)
          throw new Error(record?.permissions?.deleteReason || 'Không thể xóa hồ sơ.')
        if (target.kind === 'risk') syncDemo(risks.filter(item => item.id !== risk.id))
        else if (target.kind === 'control')
          syncDemo(
            risks.map(item =>
              item.id === risk.id
                ? { ...risk, controls: risk.controls.filter(control => control.id !== record.id) }
                : item,
            ),
          )
        else {
          const treatments = risk.treatments.filter(item => item.id !== record.id)
          syncDemo(
            risks.map(item =>
              item.id === risk.id
                ? { ...risk, treatments, status: demoRiskStatusAfterTreatments(risk.status, treatments) }
                : item,
            ),
          )
        }
      }
      return
    }
    const endpoint =
      target.kind === 'assessment'
        ? `/risk-assessments/${target.record.id}`
        : `/risk-assessments/${target.kind === 'risk' ? 'risks' : target.kind === 'control' ? 'controls' : 'treatments'}/${target.record.id}`
    await api.delete<{ deleted: true }>(endpoint)
    if (target.kind === 'risk') setSelected(undefined)
    if (target.kind === 'assessment') setSelectedAssessment(undefined)
    await Promise.all([load(), loadLookups()])
    try {
      if (target.kind === 'control' || target.kind === 'treatment') setSelected(await fetchRisk(target.riskId))
      if (selectedAssessment && !(target.kind === 'assessment' && target.record.id === selectedAssessment.id))
        setSelectedAssessment(await fetchAssessment(selectedAssessment.id))
    } catch (reason) {
      setError(`Đã xóa hồ sơ. Không thể tải lại chi tiết: ${apiMessage(reason)}`)
    }
  }

  const activeMatrix = basis === 'RESIDUAL' ? summary.residualMatrix : summary.matrix
  const statusOptions = Object.keys(statusLabels)
  const countByStatus = (...values: RiskStatus[]) =>
    values.reduce((total, value) => total + (summary.byStatus.find(item => item.label === value)?.count || 0), 0)
  const switchBasis = (next: 'INHERENT' | 'RESIDUAL') => {
    setBasis(next)
    // The same coordinates mean a different set of risks on the other grid, so a cell selection made
    // on one basis must not silently carry over to the other.
    setCell(undefined)
  }
  const selectCell = (item: MatrixCell) => {
    if (!item.count && !(cell?.likelihood === item.likelihood && cell?.impact === item.impact)) return
    setCell(current =>
      current?.likelihood === item.likelihood && current?.impact === item.impact
        ? undefined
        : { likelihood: item.likelihood, impact: item.impact },
    )
  }
  const likelihoodHint = (value: number) => {
    const step = criteria?.likelihoodScale.find(item => item.value === value)
    return step ? `${step.label}: ${step.definition}` : ''
  }
  const impactHint = (value: number) => {
    const step = criteria?.impactScale.find(item => item.value === value)
    return step ? `${step.label}: ${step.definition}` : ''
  }
  const filterByStatus =
    (...values: RiskStatus[]) =>
    () => {
      setCell(undefined)
      setLevel('')
      setTab('register')
      // Joined, so the register shows exactly the set the stage counted rather than a subset of it.
      const next = values.join(',')
      setStatus(current => (current === next ? '' : next))
    }
  /**
   * The ISO/IEC 27005 process with the live count of risks sitting at each stage, so the panel says
   * where the work actually is rather than describing the standard in the abstract.
   */
  const processStages = (criteria?.processSteps || []).map(step => {
    if (step.key === 'CONTEXT') return { ...step, count: undefined, onOpen: () => setShowCriteria(true) }
    if (step.key === 'IDENTIFICATION')
      return { ...step, count: countByStatus('IDENTIFIED'), onOpen: filterByStatus('IDENTIFIED') }
    // Every open risk already carries an inherent score, so analysis is done for all of them and the
    // stage reports coverage rather than a queue of its own.
    if (step.key === 'ANALYSIS') return { ...step, count: summary.totalOpen, onOpen: undefined }
    if (step.key === 'EVALUATION')
      return { ...step, count: countByStatus('ASSESSED'), onOpen: filterByStatus('ASSESSED') }
    if (step.key === 'TREATMENT')
      return {
        ...step,
        count: countByStatus('TREATMENT_PLANNED', 'TREATING'),
        onOpen: filterByStatus('TREATMENT_PLANNED', 'TREATING'),
      }
    if (step.key === 'ACCEPTANCE')
      return { ...step, count: countByStatus('MONITORING'), onOpen: filterByStatus('MONITORING') }
    return { ...step, count: summary.reviewDue, onOpen: undefined }
  })

  const metrics = [
    { key: '', label: 'Rủi ro đang mở', value: summary.totalOpen, note: 'Cần theo dõi và xử lý', icon: ShieldAlert },
    {
      key: 'CRITICAL',
      label: 'Nghiêm trọng',
      value: summary.critical,
      note: 'Vượt ngưỡng ưu tiên',
      icon: AlertTriangle,
    },
    { key: 'HIGH', label: 'Mức cao', value: summary.high, note: 'Cần kế hoạch kiểm soát', icon: Target },
    {
      key: 'overdue',
      label: 'Quá hạn xử lý',
      value: summary.overdue,
      note: 'Cần điều phối ngay',
      icon: ClipboardCheck,
    },
    { key: 'review', label: 'Đến hạn rà soát', value: summary.reviewDue, note: 'Chờ đánh giá lại', icon: FileCheck2 },
  ]
  return (
    <main className="risk-management">
      <header className="risk-heading">
        <div>
          <span>GRC · ISO/IEC 27005 · NIST SP 800-30</span>
          <h1>Đánh giá rủi ro CNTT</h1>
          <p>Nhận diện, đánh giá, xử lý và theo dõi rủi ro gắn với tài sản, sự cố và đơn vị chịu trách nhiệm.</p>
        </div>
        <div>
          <button className="btn secondary" onClick={() => setCreatingAssessment(true)}>
            <ClipboardCheck size={16} />
            Tạo đợt đánh giá
          </button>
          <button
            className="btn primary"
            disabled={Boolean(assessments.length && !assessments.some(item => item.permissions?.canManageRisks))}
            title={
              assessments.length && !assessments.some(item => item.permissions?.canManageRisks)
                ? 'Các đợt hiện có đang khóa việc quản lý rủi ro.'
                : undefined
            }
            onClick={() => (assessments.length ? setCreatingRisk(true) : setCreatingAssessment(true))}
          >
            <Plus size={16} />
            Ghi nhận rủi ro
          </button>
        </div>
      </header>
      {error && (
        <div className="risk-error">
          <AlertTriangle size={16} />
          {error}
        </div>
      )}
      {detailLoading && (
        <p className="risk-loading" role="status">
          Đang tải hồ sơ và quyền thao tác…
        </p>
      )}
      <section className="risk-metrics">
        {metrics.map((item, index) => (
          <button
            key={item.label}
            className={(index === 1 && level === 'CRITICAL') || (index === 2 && level === 'HIGH') ? 'active' : ''}
            onClick={() => {
              if (item.key === 'CRITICAL' || item.key === 'HIGH')
                setLevel(current => (current === item.key ? '' : item.key))
              else if (item.key === '') {
                setLevel('')
                setStatus('')
              }
            }}
          >
            <item.icon />
            <span>
              <small>{item.label}</small>
              <b>{item.value}</b>
              <em>{item.note}</em>
            </span>
          </button>
        ))}
      </section>
      <section className="risk-overview-grid">
        <article className="risk-panel risk-matrix">
          <header>
            <div>
              <h2>Ma trận rủi ro 5 × 5</h2>
              <p>Mức của từng ô lấy từ tiêu chí đã phê duyệt. Nhấp ô để xem đúng các rủi ro trong ô đó.</p>
            </div>
            <div className="risk-basis-toggle">
              <button className={basis === 'INHERENT' ? 'active' : ''} onClick={() => switchBasis('INHERENT')}>
                Vốn có
              </button>
              <button className={basis === 'RESIDUAL' ? 'active' : ''} onClick={() => switchBasis('RESIDUAL')}>
                Còn lại
              </button>
            </div>
          </header>
          <div className="matrix-body">
            <div className="matrix-axis">
              {[5, 4, 3, 2, 1].map(value => (
                <b key={value} title={impactHint(value)}>
                  {value}
                </b>
              ))}
            </div>
            <div className="matrix-cells">
              {activeMatrix.map(item => {
                const itemLevel = cellLevel(criteria, item.likelihood, item.impact)
                const active = cell?.likelihood === item.likelihood && cell?.impact === item.impact
                return (
                  <button
                    key={`${item.impact}-${item.likelihood}`}
                    className={`${(itemLevel || 'low').toLowerCase()}${active ? ' selected' : ''}`}
                    onClick={() => selectCell(item)}
                    title={`Xác suất ${item.likelihood} — ${likelihoodHint(item.likelihood)}
Ảnh hưởng ${item.impact} — ${impactHint(item.impact)}
Mức: ${itemLevel ? levelLabels[itemLevel] : '—'}`}
                  >
                    <b>{item.count}</b>
                    <small>
                      {item.likelihood}×{item.impact}
                    </small>
                  </button>
                )
              })}
            </div>
          </div>
          <div className="matrix-footer">
            <div className="matrix-legend">
              <span className="low">Thấp</span>
              <span className="medium">Trung bình</span>
              <span className="high">Cao</span>
              <span className="critical">Nghiêm trọng</span>
            </div>
            <button className="risk-link" onClick={() => setShowCriteria(true)}>
              <FileCheck2 size={14} />
              Tiêu chí đánh giá
            </button>
          </div>
          {basis === 'RESIDUAL' && summary.residualMissing > 0 && (
            <p className="matrix-note">
              {summary.residualMissing} rủi ro chưa chấm điểm còn lại nên không xuất hiện trong lưới này.
            </p>
          )}
          {cell && (
            <p className="matrix-note">
              Đang lọc ô xác suất {cell.likelihood} × ảnh hưởng {cell.impact} (
              {basis === 'RESIDUAL' ? 'còn lại' : 'vốn có'}).{' '}
              <button className="risk-link" onClick={() => setCell(undefined)}>
                Bỏ lọc
              </button>
            </p>
          )}
        </article>
        <article className="risk-panel risk-categories">
          <header>
            <div>
              <h2>Rủi ro theo nhóm</h2>
              <p>Phạm vi rủi ro đang mở.</p>
            </div>
            <BarChart3 size={18} />
          </header>
          <div>
            {summary.byCategory.slice(0, 7).map(item => {
              const max = Math.max(...summary.byCategory.map(x => x.count), 1)
              return (
                <button key={item.label} onClick={() => setQuery(item.label)}>
                  <span>{item.label}</span>
                  <i>
                    <em style={{ width: `${Math.max(5, (item.count / max) * 100)}%` }} />
                  </i>
                  <b>{item.count}</b>
                </button>
              )
            })}
            {!summary.byCategory.length && <p className="risk-empty">Chưa có rủi ro trong phạm vi.</p>}
          </div>
        </article>
        <article className="risk-panel risk-workflow">
          <header>
            <div>
              <h2>Quy trình quản lý rủi ro</h2>
              <p>{criteria?.methodology || 'ISO/IEC 27005'}</p>
            </div>
            <ShieldCheck size={18} />
          </header>
          <ol>
            {processStages.map((stage, index) => (
              <li key={stage.key} className={stage.count ? 'has-work' : ''}>
                <b>{index + 1}</b>
                <span>
                  <em>
                    {stage.name}
                    <i>{stage.clause}</i>
                  </em>
                  <small>{stage.summary}</small>
                </span>
                {stage.onOpen ? (
                  <button className="risk-stage-count" onClick={stage.onOpen}>
                    {stage.count === undefined ? 'Xem' : stage.count}
                  </button>
                ) : (
                  <span className="risk-stage-count muted">{stage.count ?? '—'}</span>
                )}
              </li>
            ))}
          </ol>
        </article>
      </section>
      <section className="risk-register">
        <header>
          <div className="risk-tabs">
            <button className={tab === 'register' ? 'active' : ''} onClick={() => setTab('register')}>
              Sổ đăng ký rủi ro <b>{risks.length}</b>
            </button>
            <button className={tab === 'assessments' ? 'active' : ''} onClick={() => setTab('assessments')}>
              Đợt đánh giá <b>{assessments.length}</b>
            </button>
          </div>
        </header>
        {tab === 'register' ? (
          <>
            <div className="risk-filters">
              <label>
                <Search size={16} />
                <input
                  value={query}
                  onChange={event => setQuery(event.target.value)}
                  placeholder="Tìm mã, tiêu đề, mối đe dọa, điểm yếu hoặc tài sản..."
                />
              </label>
              <select value={level} onChange={event => setLevel(event.target.value)}>
                <option value="">Tất cả mức rủi ro</option>
                {Object.entries(levelLabels).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
              <select
                value={statusOptions.includes(status) ? status : ''}
                onChange={event => setStatus(event.target.value)}
              >
                <option value="">
                  {status && !statusOptions.includes(status) ? 'Nhiều trạng thái' : 'Tất cả trạng thái'}
                </option>
                {Object.entries(statusLabels).map(([value, label]) => (
                  <option value={value} key={value}>
                    {label}
                  </option>
                ))}
              </select>
            </div>
            <div className="risk-table-wrap">
              <table>
                <thead>
                  <tr>
                    <th>MÃ RỦI RO</th>
                    <th>KỊCH BẢN RỦI RO</th>
                    <th>NHÓM / PHẠM VI</th>
                    <th>CHỦ SỞ HỮU</th>
                    <th>VỐN CÓ</th>
                    <th>CÒN LẠI</th>
                    <th>CHIẾN LƯỢC</th>
                    <th>HẠN XỬ LÝ</th>
                    <th>TRẠNG THÁI</th>
                    <th></th>
                  </tr>
                </thead>
                <tbody>
                  {shown.map(item => (
                    <tr key={item.id} onClick={() => void openDetail(item)}>
                      <td>
                        <b className="risk-code">{item.riskNo}</b>
                      </td>
                      <td>
                        <b>{item.title}</b>
                        <small>{item.threat}</small>
                      </td>
                      <td>
                        {item.category}
                        <small>{item.department?.name || 'Toàn công ty'}</small>
                      </td>
                      <td>{item.owner.fullName}</td>
                      <td>
                        <span className={`risk-level ${item.inherentLevel.toLowerCase()}`}>
                          {item.inherentScore} · {levelLabels[item.inherentLevel]}
                        </span>
                      </td>
                      <td>
                        {item.residualLevel ? (
                          <span className={`risk-level ${item.residualLevel.toLowerCase()}`}>
                            {item.residualScore} · {levelLabels[item.residualLevel]}
                          </span>
                        ) : (
                          <span className="muted">Chưa đánh giá</span>
                        )}
                      </td>
                      <td>{strategyLabels[item.treatmentStrategy]}</td>
                      <td className={item.dueDate && new Date(item.dueDate) < new Date() ? 'risk-overdue' : ''}>
                        {date(item.dueDate)}
                      </td>
                      <td>
                        <span className={`risk-status ${item.status.toLowerCase()}`}>{statusLabels[item.status]}</span>
                      </td>
                      <td>
                        <ChevronRight size={16} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            {loading && <div className="risk-loading">Đang tải sổ đăng ký rủi ro…</div>}
            {!loading && !shown.length && <div className="risk-empty-table">Không có rủi ro phù hợp với bộ lọc.</div>}
          </>
        ) : (
          <div className="risk-table-wrap">
            <table>
              <thead>
                <tr>
                  <th>MÃ ĐỢT</th>
                  <th>TÊN / PHẠM VI</th>
                  <th>CHỦ SỞ HỮU</th>
                  <th>PHÊ DUYỆT</th>
                  <th>THỜI GIAN</th>
                  <th>SỐ RỦI RO</th>
                  <th>TRẠNG THÁI</th>
                  <th>THAO TÁC</th>
                </tr>
              </thead>
              <tbody>
                {assessments.map(item => (
                  <tr key={item.id}>
                    <td>
                      <button className="risk-link" onClick={() => void openAssessment(item)}>
                        {item.assessmentNo}
                      </button>
                    </td>
                    <td>
                      <b>{item.title}</b>
                      <small>{item.scope}</small>
                    </td>
                    <td>{item.owner.fullName}</td>
                    <td>{item.approver?.fullName || <span className="muted">Chưa chỉ định</span>}</td>
                    <td>
                      {date(item.startDate)} → {date(item.targetDate)}
                    </td>
                    <td>{item._count?.risks || 0}</td>
                    <td>
                      <span className={`assessment-status ${item.status.toLowerCase()}`}>
                        {assessmentLabels[item.status]}
                      </span>
                    </td>
                    <td className="risk-assessment-actions">
                      <button
                        className="btn secondary"
                        disabled={detailLoading}
                        onClick={() => void openAssessment(item)}
                      >
                        Chi tiết
                      </button>
                      <RecordActions
                        permissions={item.permissions}
                        onEdit={() => void editAssessment(item)}
                        onDelete={() => void prepareDelete({ kind: 'assessment', record: item })}
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>
      <section className="risk-standard-note">
        <ShieldCheck size={20} />
        <div>
          <b>Quản trị dựa trên bằng chứng và phân tách trách nhiệm</b>
          <p>
            Điểm rủi ro được tính tại API; chủ sở hữu không được tự phê duyệt hoặc tự chấp nhận rủi ro còn lại. Mọi thay
            đổi được ghi audit log. Việc sử dụng quy trình tham chiếu không đồng nghĩa doanh nghiệp đã được chứng nhận
            ISO.
          </p>
        </div>
      </section>
      {selectedAssessment && (
        <AssessmentDetail
          key={selectedAssessment.id}
          assessment={selectedAssessment}
          onClose={() => setSelectedAssessment(undefined)}
          onEdit={() => void editAssessment(selectedAssessment)}
          onDelete={() => void prepareDelete({ kind: 'assessment', record: selectedAssessment })}
          onOpenRisk={item => void openDetail(item)}
          onReview={(decision, note) => reviewAssessment(selectedAssessment.id, decision, note)}
        />
      )}
      {selected && (
        <RiskDetail
          key={selected.id}
          risk={selected}
          criteria={criteria}
          reviewRisk={reviewRisk}
          onClose={() => setSelected(undefined)}
          onEdit={() => void editRisk(selected)}
          onDelete={() => void prepareDelete({ kind: 'risk', record: selected })}
          onControl={(record?: Control) => void openChild('control', selected, record?.id)}
          onTreatment={(record?: Treatment, complete?: boolean) =>
            void openChild('treatment', selected, record?.id, complete)
          }
          onDeleteControl={record => void prepareDelete({ kind: 'control', record, riskId: selected.id })}
          onDeleteTreatment={record => void prepareDelete({ kind: 'treatment', record, riskId: selected.id })}
        />
      )}
      {(creatingAssessment || editingAssessment) && (
        <AssessmentModal
          key={`assessment-form-${editingAssessment?.id || 'new'}`}
          assessment={editingAssessment}
          operators={operators}
          departments={departments}
          onClose={() => {
            setEditingAssessment(undefined)
            setCreatingAssessment(false)
          }}
          onSave={saveAssessment}
        />
      )}
      {showCriteria && criteria && <CriteriaModal criteria={criteria} onClose={() => setShowCriteria(false)} />}
      {(creatingRisk || editingRisk) && (
        <RiskModal
          key={`risk-form-${editingRisk?.id || 'new'}`}
          risk={editingRisk}
          assessments={assessments}
          operators={operators}
          departments={departments}
          assets={demoMode ? assets.map(item => ({ ...item, apiId: item.apiId || String(item.id) })) : assets}
          incidents={incidents}
          criteria={criteria}
          onClose={() => {
            setEditingRisk(undefined)
            setCreatingRisk(false)
          }}
          onSave={saveRisk}
        />
      )}
      {childDialog?.kind === 'control' && (
        <ControlModal
          key={childDialog.record?.id || 'new-control'}
          control={childDialog.record}
          onClose={() => setChildDialog(undefined)}
          onSave={saveChild}
        />
      )}
      {childDialog?.kind === 'treatment' && (
        <TreatmentModal
          key={`${childDialog.record?.id || 'new-treatment'}-${Boolean(childDialog.complete)}`}
          treatment={childDialog.record}
          complete={childDialog.complete}
          operators={operators}
          onClose={() => setChildDialog(undefined)}
          onSave={saveChild}
        />
      )}
      {deleteTarget && (
        <DeleteDialog
          key={`${deleteTarget.kind}-${deleteTarget.record.id}`}
          target={deleteTarget}
          onClose={() => setDeleteTarget(undefined)}
          onDelete={deleteRecord}
        />
      )}
    </main>
  )
}

/**
 * ISO/IEC 27001:2022 §6.1.2(a) requires the risk criteria to be documented information. This renders
 * exactly what the API serves, so what an auditor reads on screen is what the API used to score.
 */
function CriteriaModal({ criteria, onClose }: { criteria: Criteria; onClose: () => void }) {
  return (
    <div className="modal-backdrop" onMouseDown={event => event.target === event.currentTarget && onClose()}>
      <div className="modal risk-criteria-modal">
        <div className="modal-head">
          <div>
            <h2>Tiêu chí đánh giá rủi ro</h2>
            <p>{criteria.methodology}</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}>
            <X size={20} />
          </button>
        </div>
        <div className="risk-criteria-body">
          <section>
            <h3>Thang xác suất</h3>
            <table className="risk-criteria-table">
              <thead>
                <tr>
                  <th>Mức</th>
                  <th>Tên gọi</th>
                  <th>Định nghĩa</th>
                </tr>
              </thead>
              <tbody>
                {criteria.likelihoodScale.map(item => (
                  <tr key={item.value}>
                    <td>
                      <b>{item.value}</b>
                    </td>
                    <td>{item.label}</td>
                    <td>{item.definition}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <section>
            <h3>Thang ảnh hưởng</h3>
            <p className="risk-criteria-hint">
              Kịch bản lấy mức cao nhất mà nó chạm tới ở bất kỳ khía cạnh nào, không lấy trung bình.
            </p>
            <div className="risk-table-wrap">
              <table className="risk-criteria-table">
                <thead>
                  <tr>
                    <th>Mức</th>
                    <th>Tên gọi</th>
                    {criteria.impactDimensions.map(dimension => (
                      <th key={dimension}>{dimension}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {criteria.impactScale.map(item => (
                    <tr key={item.value}>
                      <td>
                        <b>{item.value}</b>
                      </td>
                      <td>{item.label}</td>
                      {criteria.impactDimensions.map(dimension => (
                        <td key={dimension}>{item.dimensions[dimension]}</td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section>
            <h3>Tiêu chí chấp nhận rủi ro</h3>
            <table className="risk-criteria-table">
              <thead>
                <tr>
                  <th>Mức</th>
                  <th>Bắt buộc xử lý</th>
                  <th>Được chấp nhận</th>
                  <th>Thẩm quyền phê duyệt</th>
                  <th>Chu kỳ rà soát</th>
                  <th>Quy định</th>
                </tr>
              </thead>
              <tbody>
                {criteria.acceptanceCriteria.map(item => (
                  <tr key={item.level}>
                    <td>
                      <span className={`risk-level ${item.level.toLowerCase()}`}>{item.label}</span>
                    </td>
                    <td>{item.treatmentRequired ? 'Có' : 'Không'}</td>
                    <td>{item.acceptable ? 'Có' : 'Không'}</td>
                    <td>{item.approver}</td>
                    <td>{item.reviewMonths} tháng</td>
                    <td>{item.rule}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
          <p className="risk-criteria-source">
            Tiêu chí do máy chủ cung cấp tại <code>GET /api/v1/risk-assessments/criteria</code> và được dùng chung cho
            việc chấm điểm ở API lẫn hiển thị tại đây. Sửa tiêu chí là sửa hệ thống quản lý an toàn thông tin: phải phê
            duyệt lại các đợt đánh giá đang mở.
          </p>
        </div>
        <div className="modal-actions">
          <button type="button" className="btn secondary" onClick={onClose}>
            Đóng
          </button>
        </div>
      </div>
    </div>
  )
}
