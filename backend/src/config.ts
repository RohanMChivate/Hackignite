import path from 'path';
import dotenv from 'dotenv';

dotenv.config({ path: path.resolve(process.cwd(), '../.env') });
dotenv.config();

export const config = {
  port: Number(process.env.PORT || 4000),
  mongodbUri:
    process.env.MONGODB_URI || 'mongodb://localhost:27017/pulseguard',
  jwtSecret:
    process.env.JWT_SECRET || 'hackignite_ps04_dev_jwt_secret_change_in_prod',
  corsOrigin: process.env.CORS_ORIGIN || 'http://localhost:5173',
  defaultEscalationSeconds: Number(process.env.DEFAULT_ESCALATION_SECONDS || 20),
  armingCountdownSeconds: 5,
  clusterRadiusMeters: Number(process.env.CLUSTER_RADIUS_METERS || 350),
  clusterWindowSeconds: Number(process.env.CLUSTER_WINDOW_SECONDS || 300),
};
