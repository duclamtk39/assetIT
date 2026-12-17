import { useState } from 'react'
import { createRoot } from 'react-dom/client'
import { BrowserRouter, useLocation, useNavigate } from 'react-router-dom'
import { ControlLibrary } from '../src/features/compliance/ControlLibrary'
import { DocumentLibrary } from '../src/features/compliance/DocumentLibrary'
import { complianceApi, setComplianceDemoActor } from '../src/features/compliance/compliance-api'
import '../src/styles.css'

setComplianceDemoActor({ role: 'Admin', complianceAccess: true })
function Harness() {
  const [role, setRole] = useState('Admin')
  const navigate = useNavigate()
  const location = useLocation()
  Object.assign(window, { qa: { api: complianceApi, navigate } })
  return (
    <>
      <nav aria-label="Điều hướng QA" style={{ position: 'relative', zIndex: 1000 }}>
        <button onClick={() => navigate('/compliance/controls')}>Danh mục QA</button>
        <button onClick={() => navigate('/compliance/documents')}>Tài liệu QA</button>
        <button
          onClick={() => {
            setComplianceDemoActor({ role: 'User', complianceAccess: true })
            setRole('User')
          }}
        >
          ISO QA
        </button>
        <button
          onClick={() => {
            setComplianceDemoActor({ role: 'Admin', complianceAccess: true })
            setRole('Admin')
          }}
        >
          Admin QA
        </button>
      </nav>
      {location.pathname === '/compliance/documents' ? (
        <DocumentLibrary key={role} role={role} />
      ) : (
        <ControlLibrary key={role} role={role} goRoute={navigate} />
      )}
    </>
  )
}
createRoot(document.getElementById('root')!).render(
  <BrowserRouter>
    <Harness />
  </BrowserRouter>,
)
