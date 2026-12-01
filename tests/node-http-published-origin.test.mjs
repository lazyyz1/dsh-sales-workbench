import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import test from 'node:test';
import { localRequest, trustedHarnessOrigins } from '../sales-inbox/node-http.mjs';

const fake = (host, extra = {}, remoteAddress = '127.0.0.1') => ({
  method: 'GET', url: '/sales/api/connections', headers: { host, ...extra }, socket: { remoteAddress, localPort: 3083 },
});

test('the published HTTPS Harness origin reaches the sales panel only through the loopback proxy', () => {
  const origins = trustedHarnessOrigins({ HR_WORKBENCH_PUBLIC_ORIGIN: 'https://office.example.com' });
  assert.equal(localRequest(fake('127.0.0.1:3083'), 'http:', origins).url, 'http://127.0.0.1:3083/sales/api/connections');
  assert.equal(localRequest(fake('office.example.com'), 'http:', origins).url, 'https://office.example.com/sales/api/connections');
  const post = Object.assign(Readable.from([]), fake('office.example.com', { origin: 'https://office.example.com', 'sec-fetch-site': 'same-origin' }), { method: 'POST' });
  assert.equal(new URL(localRequest(post, 'http:', origins).url).origin, 'https://office.example.com');
  assert.throws(() => localRequest(fake('office.example.com'), 'http:', []), { status: 403 });
  assert.throws(() => localRequest(fake('evil.example.com'), 'http:', origins), { status: 403 });
  assert.throws(() => localRequest(fake('office.example.com', {}, '203.0.113.9'), 'http:', origins), { status: 403 });
  assert.throws(() => localRequest(fake('office.example.com', { origin: 'https://evil.example.com' }), 'http:', origins), { status: 403 });
  assert.throws(() => localRequest(fake('office.example.com', { origin: 'http://office.example.com' }), 'http:', origins), { status: 403 });
});

test('only HTTPS origins without a path are trusted', () => {
  assert.deepEqual(trustedHarnessOrigins({ HR_WORKBENCH_PUBLIC_ORIGIN: 'http://office.example.com' }), []);
  assert.deepEqual(trustedHarnessOrigins({ HR_WORKBENCH_PUBLIC_ORIGIN: 'https://office.example.com/hr' }), []);
  assert.deepEqual(trustedHarnessOrigins({ DSH_HARNESS_PUBLIC_ORIGIN: 'https://a.example.com', HR_WORKBENCH_PUBLIC_ORIGIN: 'https://a.example.com/' })
    .map(url => url.origin), ['https://a.example.com']);
});
