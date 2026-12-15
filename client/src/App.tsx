import React from 'react';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { AuthProvider, useAuth } from './context/AuthContext';
import { DashboardLayout } from './layouts/DashboardLayout';
import { LoadingSpinner } from './components/ui';

import { LoginPage } from './pages/LoginPage';
import { DashboardPage } from './pages/DashboardPage';
import { ApprovalsPage } from './pages/ApprovalsPage';
import { AIAgentPage } from './pages/AIAgentPage';
import { AuditBackupPage } from './pages/AuditBackupPage';

import { DataEntryPage } from './modules/data-entry/DataEntryPage';
import { DataVerificationPage } from './modules/data-verification/DataVerificationPage';
import { BankReconciliationPage } from './modules/bank-reconciliation/BankReconciliationPage';
import { InvoiceCreationPage } from './modules/invoice-creation/InvoiceCreationPage';
import { VatDeclarationPage } from './modules/vat-declaration/VatDeclarationPage';
import { VatRegistrationPage } from './modules/vat-registration/VatRegistrationPage';
import { VatFilingPage } from './modules/vat-filing/VatFilingPage';
import { CtFilingPage } from './modules/ct-filing/CtFilingPage';
import { ExpiryDocumentsPage } from './modules/expiry-documents/ExpiryDocumentsPage';
import { CtRegistrationPage } from './modules/ct-registration/CtRegistrationPage';
import { CompliancePage } from './modules/compliance/CompliancePage';
import { FtaReconsiderationPage } from './modules/fta-reconsideration/FtaReconsiderationPage';
import { DeregistrationPage } from './modules/deregistration/DeregistrationPage';
import { DeregistrationDeclarationPage } from './modules/deregistration-declaration/DeregistrationDeclarationPage';
import { StampSignPage } from './modules/stamp-sign/StampSignPage';

const ProtectedRoute: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const { admin, loading } = useAuth();
  if (loading) return <LoadingSpinner label="Verifying administrator session..." />;
  if (!admin) return <Navigate to="/login" replace />;
  return <>{children}</>;
};

export const App: React.FC = () => (
  <AuthProvider>
    <BrowserRouter>
      <Routes>
        <Route path="/login" element={<LoginPage />} />
        <Route
          path="/"
          element={
            <ProtectedRoute>
              <DashboardLayout />
            </ProtectedRoute>
          }
        >
          <Route index element={<DashboardPage />} />
          <Route path="ai-agent" element={<AIAgentPage />} />
          <Route path="approvals" element={<ApprovalsPage />} />
          <Route path="audit-backups" element={<AuditBackupPage />} />

          {/* 15 Independent Modules */}
          <Route path="modules/data-entry" element={<DataEntryPage />} />
          <Route path="modules/data-verification" element={<DataVerificationPage />} />
          <Route path="modules/bank-reconciliation" element={<BankReconciliationPage />} />
          <Route path="modules/invoice-creation" element={<InvoiceCreationPage />} />
          <Route path="modules/vat-declaration" element={<VatDeclarationPage />} />
          <Route path="modules/vat-registration" element={<VatRegistrationPage />} />
          <Route path="modules/vat-filing" element={<VatFilingPage />} />
          <Route path="modules/ct-filing" element={<CtFilingPage />} />
          <Route path="modules/expiry-documents" element={<ExpiryDocumentsPage />} />
          <Route path="modules/ct-registration" element={<CtRegistrationPage />} />
          <Route path="modules/compliance" element={<CompliancePage />} />
          <Route path="modules/fta-reconsideration" element={<FtaReconsiderationPage />} />
          <Route path="modules/deregistration" element={<DeregistrationPage />} />
          <Route path="modules/deregistration-declaration" element={<DeregistrationDeclarationPage />} />
          <Route path="modules/stamp-sign" element={<StampSignPage />} />
        </Route>
        <Route path="*" element={<Navigate to="/" replace />} />
      </Routes>
    </BrowserRouter>
  </AuthProvider>
);

export default App;
