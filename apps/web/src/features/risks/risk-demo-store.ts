import type { Assessment, Risk } from './risk-types'
import { demoAssessment, demoRisks } from './risk-demo-fixtures'

export type RiskDemoState = { risks: Risk[]; assessments: Assessment[] }

export interface RiskDemoStore {
  getState(): RiskDemoState
  setState(state: RiskDemoState): void
  countControlReferences(code: string): number
}

/** Screen-independent demo state. Callers receive detached records and must set their changes. */
export function createRiskDemoStore(initial: RiskDemoState): RiskDemoStore {
  let state = structuredClone(initial)
  return {
    getState: (): RiskDemoState => structuredClone(state),
    setState: (next: RiskDemoState): void => {
      state = structuredClone(next)
    },
    countControlReferences: (code: string): number =>
      state.risks.reduce(
        (count, risk) => count + risk.controls.filter(control => control.controlCode === code).length,
        0,
      ),
  }
}

export const riskDemoStore = createRiskDemoStore({ risks: demoRisks, assessments: [demoAssessment] })
