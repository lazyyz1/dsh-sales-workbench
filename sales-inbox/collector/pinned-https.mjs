import { createHash, X509Certificate } from 'node:crypto';
import { request } from 'node:https';
import { Readable } from 'node:stream';
import { checkServerIdentity } from 'node:tls';
import { packageHashPattern } from './protocol.mjs';

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export function certificateIdentity(fingerprint) {
  return (name, certificate) => checkServerIdentity(name, certificate) ||
    (certificate.raw && sha256(certificate.raw) === fingerprint ? undefined :
      Object.assign(new Error('工作台证书指纹与安装包不一致'), { code: 'COLLECTOR_CERTIFICATE_MISMATCH' }));
}

export function pinnedFetch(origin, { certificate, fingerprint }) {
  if (!packageHashPattern.test(fingerprint || '') || typeof certificate !== 'string') throw new Error('安装包证书配置有误');
  const ca = new X509Certificate(certificate).toString();
  return (input, { method = 'GET', headers, body, signal } = {}) => {
    const url = new URL(input);
    if (url.origin !== origin || url.username || url.password) throw new Error('工作台请求地址有误');
    return new Promise((resolve, reject) => {
      const req = request(url, { method, headers, signal, ca, checkServerIdentity: certificateIdentity(fingerprint),
        agent: false, minVersion: 'TLSv1.2' }, response => {
        const status = response.statusCode;
        const resultHeaders = new Headers();
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          resultHeaders.append(response.rawHeaders[i], response.rawHeaders[i + 1]);
        }
        response.on('error', reject);
        if (status >= 300 && status < 400 || status === 204 || method === 'HEAD') {
          response.resume();
          if (status >= 300 && status < 400) return reject(new Error('工作台地址发生跳转'));
          return resolve(new Response(null, { status, headers: resultHeaders }));
        }
        resolve(new Response(Readable.toWeb(response), { status, headers: resultHeaders }));
      });
      req.on('error', reject);
      req.end(body);
    });
  };
}
