import { Router } from 'express';

import { findOrder, saveOrder } from './orderRepository';
import { createOrderSchema, orderIdSchema } from './orderSchema';
import { logger } from '../logger';

export const ordersRouter = Router();

ordersRouter.post('/orders', async (request, response, next) => {
  const requestId = request.header('x-request-id');
  try {
    const order = await saveOrder(createOrderSchema.parse(request.body));
    logger.info({ requestId, orderId: order.id }, 'Order created');
    response.status(201).json(order);
  } catch (error: unknown) {
    next(error);
  }
});

ordersRouter.get('/orders/:id', async (request, response, next) => {
  const requestId = request.header('x-request-id');
  try {
    const { id } = orderIdSchema.parse(request.params);
    const order = await findOrder(id);
    logger.info({ requestId, orderId: id, isFound: order !== undefined }, 'Order looked up');
    if (order === undefined) {
      response.status(404).end();
      return;
    }
    response.json(order);
  } catch (error: unknown) {
    next(error);
  }
});
