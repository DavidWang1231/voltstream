import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { resolve } from 'node:path';

const outputDirectory = resolve('certs/dev');
const keyPath = resolve(outputDirectory, 'server-key.pem');
const certPath = resolve(outputDirectory, 'server-cert.pem');
mkdirSync(outputDirectory, { recursive: true });

execFileSync('openssl', [
  'req', '-x509', '-newkey', 'rsa:2048', '-sha256', '-nodes', '-days', '365',
  '-subj', '/CN=localhost',
  '-addext', 'subjectAltName=DNS:localhost,IP:127.0.0.1',
  '-keyout', keyPath, '-out', certPath,
], { stdio: 'inherit' });

console.log(`Development TLS key: ${keyPath}`);
console.log(`Development TLS certificate: ${certPath}`);
console.log('These files are ignored by Git and are for localhost development only.');
