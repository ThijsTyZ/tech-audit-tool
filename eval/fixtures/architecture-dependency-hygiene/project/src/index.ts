import { z } from 'zod';

export const orderSchema = z.object({ quantity: z.number() });
