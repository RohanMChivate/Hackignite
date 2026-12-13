import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  databaseUrl:
    process.env.DATABASE_URL ||
    'postgresql://pulseguard:pulseguard_secret@localhost:5432/pulseguard',
  jwtSecret:
    process.env.JWT_SECRET || 'hackignite_ps04_dev_jwt_secret_change_in_prod',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  defaultEscalationSeconds: Number(process.env.DEFAULT_ESCALATION_SECONDS || 20),
  armingCountdownSeconds: 5,
  clusterRadiusMeters: Number(process.env.CLUSTER_RADIUS_METERS || 350),
  clusterWindowSeconds: Number(process.env.CLUSTER_WINDOW_SECONDS || 300),
  twilio: {
    enabled: process.env.TWILIO_ENABLED === 'true',
    accountSid: process.env.TWILIO_ACCOUNT_SID || '',
    authToken: process.env.TWILIO_AUTH_TOKEN || '',
    fromNumber: process.env.TWILIO_FROM_NUMBER || '',
  },
};
