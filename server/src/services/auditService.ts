import { getSupabaseAdmin } from '../config/supabase';

export type AuditStatus = 'success' | 'failure' | 'blocked';

export async function recordAudit(params: {
  actorId?: string;
  actorEmail: string;
  companyId?: string;
  module: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: Record<string, unknown>;
  previousValues?: Record<string, unknown> | null;
  newValues?: Record<string, unknown> | null;
  status?: AuditStatus;
  requestId?: string;
  ipAddress?: string;
  userAgent?: string;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('audit_logs').insert({
    actor_id: params.actorId || null,
    actor_email: params.actorEmail,
    company_id: params.companyId || null,
    module: params.module,
    action: params.action,
    entity_type: params.entityType,
    entity_id: params.entityId || null,
    details: params.details || null,
    previous_values: params.previousValues || null,
    new_values: params.newValues || null,
    status: params.status || 'success',
    request_id: params.requestId || null,
    ip_address: params.ipAddress || null,
    user_agent: params.userAgent || null,
  });

  if (error) {
    console.error('Audit log insert failed:', error.message);
  }
}

export async function createNotification(params: {
  companyId?: string;
  module: string;
  severity?: 'info' | 'warning' | 'critical';
  title: string;
  message: string;
  linkPath?: string;
}): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { error } = await supabase.from('notifications').insert({
    company_id: params.companyId || null,
    module: params.module,
    severity: params.severity || 'info',
    title: params.title,
    message: params.message,
    link_path: params.linkPath || null,
  });

  if (error) {
    console.error('Notification insert failed:', error.message);
  }
}
