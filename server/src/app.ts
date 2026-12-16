import crypto from 'crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import { env } from './config/env';
import { getSupabaseStatus } from './config/supabase';
import { requireAdminAuth } from './middleware/auth';
import { errorHandler, notFoundHandler } from './middleware/errorHandler';

import authRoutes from './routes/authRoutes';
import dashboardRoutes from './routes/dashboardRoutes';
import approvalRoutes from './routes/approvalRoutes';
import aiRoutes from './routes/aiRoutes';
import systemRoutes from './routes/systemRoutes';

// 15 Independent Modules
import dataEntryModule from './modules/dataEntry';
import dataVerificationModule from './modules/dataVerification';
import bankReconciliationModule from './modules/bankReconciliation';
import invoiceCreationModule from './modules/invoiceCreation';
import vatDeclarationModule from './modules/vatDeclaration';
import vatRegistrationModule from './modules/vatRegistration';
import vatFilingModule from './modules/vatFiling';
import ctFilingModule from './modules/ctFiling';
import expiryDocumentsModule from './modules/expiryDocuments';
import ctRegistrationModule from './modules/ctRegistration';
import complianceModule from './modules/compliance';
import ftaReconsiderationModule from './modules/ftaReconsideration';
import deregistrationModule from './modules/deregistration';
import deregistrationDeclarationModule from './modules/deregistrationDeclaration';
import stampSignModule from './modules/stampSign';

export function createApp() {
  const app = express();

  app.use(helmet());
  app.use(
    cors({
      origin: env.clientOrigin,
      credentials: true,
    })
  );
  app.use(express.json({ limit: '5mb' }));
  app.use(express.urlencoded({ extended: true }));

  app.use((req, res, next) => {
    const incoming = typeof req.headers['x-request-id'] === 'string' ? req.headers['x-request-id'].trim() : '';
    const reqId = incoming || crypto.randomUUID();
    (req as express.Request & { requestId?: string }).requestId = reqId;
    res.setHeader('X-Request-Id', reqId);
    next();
  });

  const globalLimiter = rateLimit({
    windowMs: env.rateLimitWindowMs,
    max: env.rateLimitMaxRequests,
    standardHeaders: true,
    legacyHeaders: false,
  });
  const aiLimiter = rateLimit({
    windowMs: env.rateLimitWindowMs,
    max: env.aiRateLimitMax,
    standardHeaders: true,
    legacyHeaders: false,
  });

  app.use('/api', globalLimiter);

  app.get('/api/health', (_req, res) => {
    res.json({
      status: 'ok',
      service: 'UAE AI Accounts Department Agent API',
      database: 'supabase-postgresql',
      supabase: getSupabaseStatus(),
    });
  });

  // Auth
  app.use('/api/auth', authRoutes);

  // Protected Core Routes
  app.use('/api/dashboard', requireAdminAuth, dashboardRoutes);
  app.use('/api/approvals', requireAdminAuth, approvalRoutes);
  app.use('/api/ai', requireAdminAuth, aiLimiter, aiRoutes);
  app.use('/api/system', requireAdminAuth, systemRoutes);

  // 15 Protected Independent Modules
  app.use('/api/modules/data-entry', requireAdminAuth, dataEntryModule);
  app.use('/api/modules/data-verification', requireAdminAuth, dataVerificationModule);
  app.use('/api/modules/bank-reconciliation', requireAdminAuth, bankReconciliationModule);
  app.use('/api/modules/invoice-creation', requireAdminAuth, invoiceCreationModule);
  app.use('/api/modules/vat-declaration', requireAdminAuth, vatDeclarationModule);
  app.use('/api/modules/vat-registration', requireAdminAuth, vatRegistrationModule);
  app.use('/api/modules/vat-filing', requireAdminAuth, vatFilingModule);
  app.use('/api/modules/ct-filing', requireAdminAuth, ctFilingModule);
  app.use('/api/modules/expiry-documents', requireAdminAuth, expiryDocumentsModule);
  app.use('/api/modules/ct-registration', requireAdminAuth, ctRegistrationModule);
  app.use('/api/modules/compliance', requireAdminAuth, complianceModule);
  app.use('/api/modules/fta-reconsideration', requireAdminAuth, ftaReconsiderationModule);
  app.use('/api/modules/deregistration', requireAdminAuth, deregistrationModule);
  app.use('/api/modules/deregistration-declaration', requireAdminAuth, deregistrationDeclarationModule);
  app.use('/api/modules/stamp-sign', requireAdminAuth, stampSignModule);

  app.use(notFoundHandler);
  app.use(errorHandler);

  return app;
}
