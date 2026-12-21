import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
const path =
  process.platform === 'win32'
    ? join(process.env.SystemRoot, 'System32', 'drivers', 'etc', 'hosts')
    : '/etc/hosts';
const entries = readFileSync(path, 'utf8')
  .split(/\r?\n/)
  .map((line) => line.split('#')[0].trim().toLowerCase().split(/\s+/))
  .filter((parts) => parts.includes('goodbot.local'));
if (entries.some(([ip]) => ip !== '127.0.0.2'))
  throw new Error('Conflicting goodbot.local mapping');
if (!entries.length) appendFileSync(path, '\r\n127.0.0.2 goodbot.local\r\n', 'ascii');
