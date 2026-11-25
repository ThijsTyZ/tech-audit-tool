import express from 'express';

export const app = express();

app.get('/orders', (_request, response) => {
  response.json([]);
});

app.post('/refunds', (_request, response) => {
  response.status(201).end();
});
