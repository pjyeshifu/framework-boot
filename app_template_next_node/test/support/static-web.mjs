import express from 'express';
import { request } from 'node:http';

const app = express();
app.use('/api', (req, res) => {
  const target = new URL(req.originalUrl, process.env.BACKEND_ORIGIN);
  const upstream = request(
    target,
    { method: req.method, headers: req.headers },
    (reply) => {
      res.writeHead(reply.statusCode ?? 502, reply.headers);
      reply.pipe(res);
    },
  );
  upstream.on('error', () => {
    if (!res.headersSent) res.sendStatus(502);
    else res.destroy();
  });
  res.on('close', () => upstream.destroy());
  req.pipe(upstream);
});
app.use(express.static('dist/frontend', { extensions: ['html'] }));
app.listen(3310, '127.0.0.1');
