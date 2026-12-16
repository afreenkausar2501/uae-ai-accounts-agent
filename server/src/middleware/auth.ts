import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { env } from '../config/env';
import { getSupabaseAdmin } from '../config/supabase';
import { mapAdmin } from '../db/mappers';
import { IAdmin } from '../types/models';

export interface AuthRequest extends Request {
  admin?: IAdmin;
  requestId?: string;
}

export interface JwtPayload {
  sub: string;
  email: string;
  role: 'admin';
}

export async function requireAdminAuth(req: AuthRequest, res: Response, next: NextFunction): Promise<void> {
  try {
    const authHeader = req.headers.authorization;
    const token = authHeader?.startsWith('Bearer ') ? authHeader.slice(7).trim() : null;

    if (!token) {
      res.status(401).json({ error: 'Authentication required. Please sign in.' });
      return;
    }

    const decoded = jwt.verify(token, env.jwtSecret) as JwtPayload;
    const supabase = getSupabaseAdmin();
    const { data, error } = await supabase
      .from('admins')
      .select('*')
      .eq('id', decoded.sub)
      .eq('is_active', true)
      .is('deleted_at', null)
      .maybeSingle();

    if (error || !data) {
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    }

    const admin = mapAdmin(data);
    if (admin.role !== 'admin') {
      res.status(403).json({ error: 'Administrator access required.' });
      return;
    }

    req.admin = admin;
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired authentication token.' });
  }
}

export function signAdminToken(admin: IAdmin): string {
  const payload: JwtPayload = {
    sub: admin.id,
    email: admin.email,
    role: admin.role,
  };
  return jwt.sign(payload, env.jwtSecret, {
    expiresIn: env.jwtExpiresIn as jwt.SignOptions['expiresIn'],
  });
}
