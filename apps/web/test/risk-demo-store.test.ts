import assert from 'node:assert/strict'
import test from 'node:test'
import { createRiskDemoStore, riskDemoStore } from '../src/features/risks/risk-demo-store'
import { demoAssessment, demoRisks } from '../src/features/risks/risk-demo-fixtures'

test('risk store seeds real fixtures before risk screen mounts and counts exact codes over all states', () => {
  assert.equal(riskDemoStore.countControlReferences('A.8.14'), 1)
  const risks = structuredClone(demoRisks)
  risks[1].status = 'CLOSED'
  risks[1].controls = [
    { ...risks[0].controls[0], id: 'second', controlCode: 'A.8.14' },
    { ...risks[0].controls[0], id: 'lower', controlCode: 'a.8.14' },
    { ...risks[0].controls[0], id: 'free', controlCode: 'FREE-TEXT' },
    { ...risks[0].controls[0], id: 'empty', controlCode: null },
  ]
  const store = createRiskDemoStore({ risks, assessments: [demoAssessment] })
  assert.equal(store.countControlReferences('A.8.14'), 2)
  assert.equal(store.countControlReferences('a.8.14'), 1)
  assert.equal(store.countControlReferences('FREE-TEXT'), 1)
  assert.equal(store.countControlReferences('missing'), 0)
})

test('risk store clones getState/setState and retains child updates and risk deletion across consumers', () => {
  const first = createRiskDemoStore({ risks: demoRisks, assessments: [demoAssessment] })
  const second = createRiskDemoStore({ risks: demoRisks, assessments: [demoAssessment] })
  const initial = JSON.stringify(demoRisks)
  const local = first.getState()
  local.risks[0].controls[0].controlCode = 'CUSTOM'
  assert.equal(first.countControlReferences('A.8.14'), 1)
  first.setState(local)
  local.risks[0].controls.length = 0
  assert.equal(first.countControlReferences('CUSTOM'), 1)
  assert.equal(second.countControlReferences('A.8.14'), 1)
  assert.equal(JSON.stringify(demoRisks), initial)
  const mountedAgain = first.getState()
  assert.equal(mountedAgain.risks[0].controls[0].controlCode, 'CUSTOM')
  mountedAgain.risks = mountedAgain.risks.filter(risk => risk.id !== 'r1')
  first.setState(mountedAgain)
  assert.equal(first.countControlReferences('CUSTOM'), 0)
  assert.equal(first.getState().assessments[0].id, demoAssessment.id)
})
