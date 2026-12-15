import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError } from '../db/mappers';
import { AppError } from '../middleware/errorHandler';
import { createNotification, recordAudit } from '../services/auditService';
import { IAdmin } from '../types/models';

export async function createApprovalRequest(params: {
  companyId?: string;
  module: string;
  entityType: string;
  entityId: string;
  actionType: string;
  title: string;
  summary: string;
  payloadSnapshot?: Record<string, unknown>;
  requestedBy?: string;
}) {
  const supabase = getSupabaseAdmin();
  const { data, error } = await supabase
    .from('approvals')
    .insert({
      company_id: params.companyId || null,
      module: params.module,
      entity_type: params.entityType,
      entity_id: params.entityId,
      action_type: params.actionType,
      title: params.title,
      summary: params.summary,
      payload_snapshot: params.payloadSnapshot || null,
      requested_by: params.requestedBy || 'AI Agent / System',
      status: 'pending',
    })
    .select('*')
    .single();

  assertNoDbError(error, 'Create approval request');

  await createNotification({
    companyId: params.companyId,
    module: params.module,
    severity: 'warning',
    title: `Approval Required: ${params.title}`,
    message: params.summary,
    linkPath: '/approvals',
  });

  return { ...data, _id: data.id };
}

export async function decideApproval(params: {
  approvalId: string;
  decision: 'approved' | 'rejected' | 'edited_and_approved';
  admin: IAdmin;
  reviewerNotes?: string;
  editedFields?: Record<string, unknown>;
  ipAddress?: string;
}) {
  const supabase = getSupabaseAdmin();
  const { data: approval, error: fetchError } = await supabase
    .from('approvals')
    .select('*')
    .eq('id', params.approvalId)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(fetchError, 'Fetch approval request');
  if (!approval) {
    throw new AppError('Approval request not found', 404);
  }
  if (approval.status !== 'pending') {
    throw new AppError(`Approval request is already ${approval.status}`, 400);
  }

  const nowIso = new Date().toISOString();
  const { data: updatedApproval, error: updateAppErr } = await supabase
    .from('approvals')
    .update({
      status: params.decision,
      reviewed_by: params.admin.id,
      reviewed_at: nowIso,
      reviewer_notes: params.reviewerNotes || null,
    })
    .eq('id', params.approvalId)
    .select('*')
    .single();

  assertNoDbError(updateAppErr, 'Update approval decision');

  const isApproved = params.decision === 'approved' || params.decision === 'edited_and_approved';

  switch (approval.entity_type) {
    case 'Invoice': {
      const { data: inv } = await supabase.from('invoices').select('history').eq('id', approval.entity_id).maybeSingle();
      const nextStatus = isApproved ? 'approved' : 'draft';
      const history = Array.isArray(inv?.history) ? [...inv.history] : [];
      history.push({ status: nextStatus, changedBy: params.admin.email, changedAt: nowIso, note: params.reviewerNotes });
      const { error } = await supabase
        .from('invoices')
        .update({
          status: nextStatus,
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
          ...(params.editedFields && isApproved && params.editedFields.notes ? { notes: String(params.editedFields.notes) } : {}),
          history,
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved Invoice');
      break;
    }
    case 'Reconciliation': {
      const { error } = await supabase
        .from('reconciliations')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
          ...(params.reviewerNotes ? { notes: params.reviewerNotes } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved Reconciliation');
      break;
    }
    case 'VATDeclaration': {
      const { error } = await supabase
        .from('vat_declarations')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
          ...(params.editedFields && isApproved && params.editedFields.declarationContent
            ? { declaration_content: String(params.editedFields.declarationContent) }
            : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved VATDeclaration');
      break;
    }
    case 'VATRegistration': {
      const { error } = await supabase
        .from('vat_registrations')
        .update({
          status: isApproved ? 'approved_for_submission' : 'rejected',
          ...(isApproved ? { admin_approved_by: params.admin.id, admin_approved_at: nowIso } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved VATRegistration');
      break;
    }
    case 'VATFilingReview': {
      const { error } = await supabase
        .from('vat_filing_reviews')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved VATFilingReview');
      break;
    }
    case 'CorporateTaxRegistration': {
      const { error } = await supabase
        .from('corporate_tax_registrations')
        .update({
          status: isApproved ? 'approved_for_submission' : 'rejected',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved CorporateTaxRegistration');
      break;
    }
    case 'CorporateTaxFilingReview': {
      const { error } = await supabase
        .from('corporate_tax_filing_reviews')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved CorporateTaxFilingReview');
      break;
    }
    case 'FTAReconsideration': {
      const { error } = await supabase
        .from('fta_reconsideration_letters')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
          ...(params.editedFields && isApproved && params.editedFields.draftContent
            ? { draft_content: String(params.editedFields.draftContent) }
            : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved FTAReconsideration');
      break;
    }
    case 'Deregistration': {
      const { error } = await supabase
        .from('deregistrations')
        .update({
          status: isApproved ? 'approved_for_submission' : 'rejected',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved Deregistration');
      break;
    }
    case 'DeregistrationDeclaration': {
      const { error } = await supabase
        .from('deregistration_declarations')
        .update({
          status: isApproved ? 'approved' : 'draft',
          ...(isApproved ? { approved_by: params.admin.id, approved_at: nowIso } : {}),
          ...(params.editedFields && isApproved && params.editedFields.declarationContent
            ? { declaration_content: String(params.editedFields.declarationContent) }
            : {}),
        })
        .eq('id', approval.entity_id);
      assertNoDbError(error, 'Update approved DeregistrationDeclaration');
      break;
    }
    default:
      break;
  }

  await recordAudit({
    actorId: params.admin.id,
    actorEmail: params.admin.email,
    companyId: approval.company_id || undefined,
    module: approval.module,
    action: `APPROVAL_${params.decision.toUpperCase()}`,
    entityType: approval.entity_type,
    entityId: approval.entity_id,
    details: { approvalId: approval.id, reviewerNotes: params.reviewerNotes },
    ipAddress: params.ipAddress,
  });

  return { ...updatedApproval, _id: updatedApproval.id };
}
