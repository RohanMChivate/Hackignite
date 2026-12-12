import { Server as HttpServer } from 'http';
import { Server as SocketIOServer } from 'socket.io';
import { config } from './config.js';
import { verifyToken } from './auth.js';

let ioInstance: SocketIOServer | null = null;

export function initRealtime(httpServer: HttpServer): SocketIOServer {
  const io = new SocketIOServer(httpServer, {
    cors: {
      origin: true,
      methods: ['GET', 'POST'],
    },
  });

  // Strict JWT authentication on Socket.IO handshake
  io.use((socket, next) => {
    const token =
      (socket.handshake.auth?.token as string | undefined) ||
      (socket.handshake.headers.authorization?.replace(/^Bearer\s+/i, '') ?? undefined);
    if (!token) {
      return next(new Error('Authentication required for realtime stream'));
    }
    try {
      const payload = verifyToken(token);
      socket.data.user = payload;
      return next();
    } catch {
      return next(new Error('Invalid realtime JWT token'));
    }
  });

  io.on('connection', (socket) => {
    const user = socket.data.user as { sub: string; role: string };
    // Every user joins ONLY their own private room; server pushes strictly scoped payloads.
    socket.join(`user:${user.sub}`);
    if (user.role === 'coordinator') {
      socket.join('role:coordinator');
    }
  });

  ioInstance = io;
  return io;
}

export function emitToUser(userId: string, event: string, payload: unknown): void {
  if (!ioInstance) return;
  ioInstance.to(`user:${userId}`).emit(event, payload);
}

export function emitToCoordinators(event: string, payload: unknown): void {
  if (!ioInstance) return;
  ioInstance.to('role:coordinator').emit(event, payload);
}
