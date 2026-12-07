import { createServer } from 'node:http';
import { loadServerEnv } from './env.js';
import { getServerHealth } from './health.js';

const env = loadServerEnv();

const server = createServer((req, res) => {
  if (req.method === 'GET' && req.url === '/health') {
    res.writeHead(200, { 'content-type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(getServerHealth()));
    return;
  }

  res.writeHead(404, { 'content-type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify({ code: 'NOT_FOUND', message: 'Route not found' }));
});

server.listen(env.port, '127.0.0.1', () => {
  console.info(
    `[clipopo/server] listening on http://127.0.0.1:${String(env.port)} (${env.nodeEnv})`,
  );
});
