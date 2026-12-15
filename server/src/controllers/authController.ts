import { Request, Response } from 'express';
import bcrypt from 'bcryptjs';
import { z } from 'zod';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { assertNoDbError, mapAdmin } from '../db/mappers';
import { AuthRequest, signAdminToken } from '../middleware/auth';
import { AppError } from '../middleware/errorHandler';
import { recordAudit } from '../services/auditService';

export const loginSchema = z.object({
  email: z.string().email(),
  password: z.string().min(6),
});

export const changePasswordSchema = z.object({
  currentPassword: z.string().min(6),
  newPassword: z.string().min(8),
});

export async function ensureDefaultAdminExists(): Promise<void> {
  const supabase = getSupabaseAdmin();
  const { count, error } = await supabase
    .from('admins')
    .select('id', { count: 'exact', head: true })
    .is('deleted_at', null);

  assertNoDbError(error, 'Check existing admins');

  if (!count || count === 0) {
    const passwordHash = await bcrypt.hash(env.adminPassword, env.bcryptSaltRounds);
    const { error: insertError } = await supabase.from('admins').insert({
      name: env.adminName,
      email: env.adminEmail.toLowerCase(),
      password_hash: passwordHash,
      role: 'admin',
      is_active: true,
    });
    assertNoDbError(insertError, 'Seed default admin');
  }
}

export async function loginAdmin(req: Request, res: Response): Promise<void> {
  const { email, password } = req.body as z.infer<typeof loginSchema>;
  const supabase = getSupabaseAdmin();

  const { data, error } = await supabase
    .from('admins')
    .select('*')
    .eq('email', email.toLowerCase())
    .eq('is_active', true)
    .is('deleted_at', null)
    .maybeSingle();

  assertNoDbError(error, 'Admin login lookup');

  if (!data) {
    throw new AppError('Invalid email or password.', 401);
  }

  const admin = mapAdmin(data);
  const valid = await bcrypt.compare(password, admin.passwordHash);
  if (!valid) {
    throw new AppError('Invalid email or password.', 401);
  }

  const nowIso = new Date().toISOString();
  const { error: updateError } = await supabase
    .from('admins')
    .update({ last_login_at: nowIso })
    .eq('id', admin.id);
  assertNoDbError(updateError, 'Update admin last_login_at');

  const token = signAdminToken(admin);

  await recordAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    module: 'auth',
    action: 'ADMIN_LOGIN',
    entityType: 'Admin',
    entityId: admin.id,
    ipAddress: req.ip,
    userAgent: req.headers['user-agent'],
  });

  res.json({
    token,
    admin: {
      id: admin.id,
      _id: admin.id,
      name: admin.name,
      email: admin.email,
      role: admin.role,
      lastLoginAt: nowIso,
    },
  });
}

export async function getAdminProfile(req: AuthRequest, res: Response): Promise<void> {
  const admin = req.admin!;
  res.json({
    admin: {
      id: admin.id,
      _id: admin.id,
      name: admin.name,
      email: admin.email,
      role: admin.role,
      lastLoginAt: admin.lastLoginAt,
      createdAt: admin.createdAt,
    },
  });
}

export async function changeAdminPassword(req: AuthRequest, res: Response): Promise<void> {
  const admin = req.admin!;
  const { currentPassword, newPassword } = req.body as z.infer<typeof changePasswordSchema>;

  const valid = await bcrypt.compare(currentPassword, admin.passwordHash);
  if (!valid) {
    throw new AppError('Current password is incorrect.', 400);
  }

  const newHash = await bcrypt.hash(newPassword, env.bcryptSaltRounds);
  const supabase = getSupabaseAdmin();
  const { error } = await supabase
    .from('admins')
    .update({ password_hash: newHash })
    .eq('id', admin.id);
  assertNoDbError(error, 'Change admin password');

  await recordAudit({
    actorId: admin.id,
    actorEmail: admin.email,
    module: 'auth',
    action: 'ADMIN_PASSWORD_CHANGED',
    entityType: 'Admin',
    entityId: admin.id,
    ipAddress: req.ip,
  });

  res.json({ message: 'Password updated successfully.' });
}
