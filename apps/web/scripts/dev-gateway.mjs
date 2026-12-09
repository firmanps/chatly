import { createServer, request } from 'node:http';
import { pathToFileURL } from 'node:url';

function removeForwardingHeaders(headers) {
  for (const name of Object.keys(headers)) {
    if (name.startsWith('x-forwarded-') || name === 'forwarded' || name === 'proxy-authorization') {
      delete headers[name];
    }
  }
}

export function createDevGateway({ webPort = 3000, apiPort = 4002 } = {}) {
  function upstream(incoming, response) {
    const path = incoming.url?.startsWith('/') ? incoming.url : '/';
    const pathname = path.split('?', 1)[0];
    const chat = pathname === '/socket.io/' || pathname === '/socket.io';
    const headers = { ...incoming.headers };
    removeForwardingHeaders(headers);
    if (chat) {
      const access = headers.cookie?.split(';').find((part) => part.trimStart().startsWith('accessToken='));
      delete headers.cookie;
      if (access) headers.cookie = access.trim();
    }
    return request({
      hostname: '127.0.0.1',
      port: chat ? apiPort : webPort,
      path,
      method: incoming.method,
      headers,
    }, response);
  }

  const server = createServer((incoming, outgoing) => {
    const forward = upstream(incoming, (reply) => {
      outgoing.writeHead(reply.statusCode, reply.rawHeaders);
      reply.pipe(outgoing);
      outgoing.on('close', () => reply.destroy());
    });
    forward.on('error', () => {
      if (!outgoing.headersSent) outgoing.writeHead(502, { 'Cache-Control': 'no-store' });
      outgoing.end();
    });
    outgoing.on('close', () => forward.destroy());
    incoming.pipe(forward);
  });

  server.on('upgrade', (incoming, client, head) => {
    const forward = upstream(incoming, (reply) => {
      reply.resume();
      client.end(`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}\r\nConnection: close\r\n\r\n`);
    });
    client.on('error', () => forward.destroy());
    client.on('close', () => forward.destroy());
    forward.on('error', () => client.destroy());
    forward.on('upgrade', (reply, target, upgradeHead) => {
      if (client.destroyed) {
        target.destroy();
        return;
      }
      const lines = [`HTTP/1.1 ${reply.statusCode} ${reply.statusMessage}`];
      for (let i = 0; i < reply.rawHeaders.length; i += 2) {
        lines.push(`${reply.rawHeaders[i]}: ${reply.rawHeaders[i + 1]}`);
      }
      client.write(lines.join('\r\n') + '\r\n\r\n');
      if (upgradeHead.length) client.write(upgradeHead);
      if (head.length) target.write(head);
      target.on('error', () => client.destroy());
      target.on('close', () => client.destroy());
      client.on('close', () => target.destroy());
      target.pipe(client).pipe(target);
    });
    forward.end();
  });
  return server;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const port = Number(process.env.CHATLY_GATEWAY_PORT || 8080);
  const gateway = createDevGateway({
    webPort: Number(process.env.CHATLY_WEB_PORT || 3000),
    apiPort: Number(process.env.CHATLY_API_PORT || 4002),
  });
  gateway.listen(port, '127.0.0.1', () => console.log(`Chatly development gateway: http://localhost:${port}`));
}
