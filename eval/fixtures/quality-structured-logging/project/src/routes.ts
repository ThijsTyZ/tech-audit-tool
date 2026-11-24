import express from 'express';

import { logger } from './logger';

export const app = express();

app.get('/orders/:id', (request, response) => {
  logger.info({ orderId: request.params.id }, 'Loading order');
  response.json({ id: request.params.id });
});
