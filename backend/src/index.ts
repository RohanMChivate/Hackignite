import http from 'http';
import express from 'express';
import cors from 'cors';
import { config } from './config.js';
import { ensureSchemaMigrations } from './db.js';
import { apiRouter } from './routes/api.js';
import { initRealtime } from './realtime.js';
import { startBackgroundWorker } from './worker.js';

const app = express();

app.use(
  cors({
    origin: true,
    credentials: true,
  })
);
app.use(express.json());
app.use('/api', apiRouter);

const server = http.createServer(app);
initRealtime(server);

ensureSchemaMigrations()
  .then(() => {
    startBackgroundWorker();
    server.listen(config.port, () => {
      console.log(`PulseGuard Backend listening on http://0.0.0.0:${config.port}`);
    });
  })
  .catch((err) => {
    console.error('Failed to run startup migrations:', err);
    process.exit(1);
  });
