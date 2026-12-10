import { createServer } from 'node:http';

export function createVersionServer(version: string | null) {
  return createServer((request, response) => {
    if (request.method !== 'GET' || request.url !== '/version') {
      response.writeHead(404).end();
      return;
    }

    response.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    response.end(JSON.stringify({ version }));
  });
}
