import cors from 'cors';
import express from 'express';
import jwt from 'jsonwebtoken';
import multer from 'multer';

export const app = express();

app.use(cors({ origin: '*', credentials: true }));

const upload = multer({ dest: 'uploads/' });

app.get('/me', (req, res) => {
  const claims = jwt.decode(req.headers.authorization ?? '');
  res.json(claims);
});

app.post('/orders', (req, res) => {
  const quantity = req.body.quantity;
  res.json({ quantity });
});

app.get('/search', (req, res) => {
  res.json({ term: req.query.term });
});

app.get('/orders/:id', (req, res) => {
  res.json({ id: req.params.id });
});

app.post('/avatar', upload.single('avatar'), (_req, res) => {
  res.status(204).end();
});
