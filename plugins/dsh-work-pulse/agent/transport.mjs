import http from 'node:http';
import https from 'node:https';

// Keep the upload body under caller ownership. Fetch's BufferSource conversion copies it.
export function postBytes(url, { headers, body, signal }) {
  const target = new URL(url);
  const transport = target.protocol === 'https:' ? https : http;
  return new Promise((resolve, reject) => {
    const req = transport.request(target, { method: 'POST', headers: { ...headers, 'content-length': body.length }, signal }, res => {
      const chunks = [];
      let size = 0;
      res.on('error', reject);
      res.on('data', chunk => {
        size += chunk.length;
        if (size > 65536) req.destroy(new Error('Oversized Work Pulse response'));
        else chunks.push(chunk);
      });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode,
        json: async () => JSON.parse(Buffer.concat(chunks).toString('utf8')) }));
    });
    req.on('error', reject);
    req.end(body);
  });
}
