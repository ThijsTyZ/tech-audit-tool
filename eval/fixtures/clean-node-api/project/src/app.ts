import express from 'express';
import rateLimit from 'express-rate-limit';
import helmet from 'helmet';

import { ordersRouter } from './orders/ordersRouter';

export function createApp(): express.Express {
  const app = express();
  app.use(helmet());
  app.use(rateLimit({ windowMs: 60_000, limit: 100 }));
  app.use(express.json({ limit: '100kb' }));
  app.use(ordersRouter);
  return app;
}
