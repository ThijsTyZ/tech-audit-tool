import { z } from 'zod';

export const createOrderSchema = z.object({
  customerId: z.string().uuid(),
  quantity: z.number().int().positive(),
});

export const orderIdSchema = z.object({ id: z.string().uuid() });

export type CreateOrder = z.infer<typeof createOrderSchema>;
