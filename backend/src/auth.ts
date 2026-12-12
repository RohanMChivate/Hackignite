import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import { config } from './config.js';
import { col, UserDoc } from './db.js';

export interface AuthUser {
  id: string;
  email: string;
  fullName: string;
  phone: string;
  role: 'citizen' | 'responder' | 'coordinator';
  avatarColor: string;
  lastLat: number | null;
  lastLng: number | null;
}

export interface JwtPayload {
  sub: string;
  role: 'citizen' | 'responder' | 'coordinator';
  email: string;
}

export interface AuthenticatedRequest extends Request {
  user?: JwtPayload;
}

export function signToken(user: {
  id: string;
  role: 'citizen' | 'responder' | 'coordinator';
  email: string;
}): string {
  return jwt.sign(
    { sub: user.id, role: user.role, email: user.email } satisfies JwtPayload,
    config.jwtSecret,
    { expiresIn: '12h' }
  );
}

export function verifyToken(token: string): JwtPayload {
  return jwt.verify(token, config.jwtSecret) as JwtPayload;
}

export function requireAuth(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): void {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) {
    res.status(401).json({ error: 'Missing Bearer token' });
    return;
  }
  const token = header.slice('Bearer '.length).trim();
  try {
    req.user = verifyToken(token);
    next();
  } catch {
    res.status(401).json({ error: 'Invalid or expired token' });
  }
}

export async function authenticateUser(
  email: string,
  password: string
): Promise<{ token: string; user: AuthUser } | null> {
  const users = await col<UserDoc>('users');
  const row = await users.findOne({ email: email.toLowerCase().trim() });
  if (!row) return null;

  const ok = await bcrypt.compare(password, row.password_hash);
  if (!ok) return null;

  const user: AuthUser = {
    id: row.id,
    email: row.email,
    fullName: row.full_name,
    phone: row.phone,
    role: row.role,
    avatarColor: row.avatar_color,
    lastLat: row.last_lat,
    lastLng: row.last_lng,
  };

  const token = signToken({ id: user.id, role: user.role, email: user.email });
  return { token, user };
}
