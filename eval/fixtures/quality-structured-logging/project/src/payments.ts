import express from 'express';

import { logger } from './logger';

export const payments = express.Router();

payments.post('/payments', (request, response) => {
  const requestId = request.header('x-request-id');
  logger.info({ requestId, amountInCents: request.body.amountInCents }, 'Payment received');
  response.status(202).end();
});
