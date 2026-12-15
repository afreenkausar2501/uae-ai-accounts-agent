import { getSupabaseAdmin } from '../config/supabase';

export async function recordAudit(params: {
  actorId?: string;
  actorEmail: string;
  companyId?: string;
  module: string;
  action: string;
  entityType: string;
  entityId?: string;
  details?: Record<string, unknown>;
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
