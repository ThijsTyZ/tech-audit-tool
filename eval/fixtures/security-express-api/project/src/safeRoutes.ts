import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';

import { orderSchema } from './schemas';

export const router = express.Router();

router.use(cors({ origin: ['https://shop.example.com'], credentials: true }));

router.get('/me', (req, res) => {
  const claims = jwt.verify(req.headers.authorization ?? '', process.env.JWT_SECRET ?? '');
  res.json(claims);
});

router.post('/orders', (req, res) => {
  const order = orderSchema.parse(req.body);
  res.json(order);
});
