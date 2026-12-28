// Ephemeral HTTPS endpoint for the isolated Kanto test server. Never change trust on the host.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:https';
import { request } from 'node:http';
import { join } from 'node:path';

export async function serveHTTPS(kano, delayedChat) {
  const file = name => join(kano.home, name);
  writeFileSync(file('cert.cfg'), '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nbasicConstraints=critical,CA:TRUE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-sha256',
    '-keyout', file('key.pem'), '-out', file('cert.pem'), '-config', file('cert.cfg')], { stdio: 'pipe' });
  execFileSync('openssl', ['x509', '-in', file('cert.pem'), '-outform', 'der', '-out', file('cert.der')]);
  const proxy = createServer({ key: readFileSync(file('key.pem')), cert: readFileSync(file('cert.pem')) }, (input, output) => {
    const upstream = request({ hostname: '127.0.0.1', port: kano.port, path: input.url, method: input.method,
      headers: { ...input.headers, 'x-forwarded-proto': 'https', 'x-forwarded-for': '127.0.0.1' } }, response => {
      output.writeHead(response.statusCode, response.headers);
      response.pipe(output);
    });
    upstream.on('error', () => output.destroy());
    output.on('close', () => upstream.destroy());
    if (delayedChat && input.url === '/api/chats/' + delayedChat) setTimeout(() => input.pipe(upstream), 180);
    else input.pipe(upstream);
  });
  await new Promise((resolve, reject) => proxy.once('error', reject).listen(0, '127.0.0.1', resolve));
  return proxy;
}
