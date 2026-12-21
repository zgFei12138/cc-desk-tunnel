// Build an unsigned per-user installer on Linux. The native Windows job additionally runs the GUI smoke test.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
  readdirSync,
} from 'node:fs';
import { join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import asar from '@electron/asar';
import { NODE, nodeRuntimes, stageCcdt, stageDesktop } from './package-desktop.mjs';

const online = process.argv.includes('--online');
const manifest = [];
const root = fileURLToPath(new URL('..', import.meta.url));
const read = (path) => readFileSync(join(root, path), 'utf8');
const version = JSON.parse(read('apps/desktop/package.json')).version;
const electron = JSON.parse(read('node_modules/electron/package.json')).version;
const cache = join(root, '.tools/win');
const output = join(root, 'artifacts/windows');
mkdirSync(cache, { recursive: true });
mkdirSync(output, { recursive: true });
mkdirSync(join(root, '.local'), { recursive: true });
const work = mkdtempSync(join(root, '.local/cross-'));
const stage = join(work, 'payload');
const resources = join(stage, 'resources');
const vendor = join(resources, 'vendor');
const cli = join(resources, 'cxdt');
const app = join(work, 'app');
function unpack(name, url, expected, destination) {
  manifest.push({ name, url, sha: expected });
  const archive = join(cache, name);
  if (!existsSync(archive)) execFileSync('curl', ['--retry', '2', '-fsSL', url, '-o', archive]);
  if (!expected || createHash('sha256').update(readFileSync(archive)).digest('hex') !== expected)
    throw Error('Checksum mismatch: ' + name);
  execFileSync('unzip', ['-q', archive, '-d', destination]);
}
try {
  const zip = 'electron-v' + electron + '-win32-x64.zip';
  unpack(
    zip,
    'https://github.com/electron/electron/releases/download/v' + electron + '/' + zip,
    JSON.parse(read('node_modules/electron/checksums.json'))[zip],
    stage,
  );
  renameSync(join(stage, 'electron.exe'), join(stage, 'Codex Desk Tunnel.exe'));
  rmSync(join(resources, 'default_app.asar'), { force: true });
  mkdirSync(vendor, { recursive: true });
  // Keep the pinned Microsoft archives in sync with the Windows build.
  const pins = read('scripts/prepare-windows.ps1').matchAll(
    /Get-VerifiedArchive '([^']+)' '(https:[^']+)' '([a-f0-9]{64})'/g,
  );
  for (const [, name, url, sha] of pins)
    unpack(name, url, sha, name.startsWith('OpenSSH') ? vendor : join(vendor, 'pwsh'));
  renameSync(join(vendor, 'OpenSSH-Win64'), join(vendor, 'openssh'));
  renameSync(join(vendor, 'openssh/sshd.exe'), join(vendor, 'openssh/ccdt-sshd.exe'));
  await stageDesktop(root, app, {
    platform: 'win32',
    description: 'Codex Desk Tunnel for Windows',
    files: ['prepare-ssh.ps1', 'component-host.ps1', 'job-object.ps1', 'bg-host.ps1'],
  });
  const archive = join(resources, 'app.asar');
  await asar.createPackageWithOptions(app, archive, { unpack: '*.ps1' });
  for (const path of [
    'electron/main.cjs',
    'electron/proxy-bridge.mjs',
    'dist/index.html',
    'node_modules/ssh2/package.json',
  ])
    asar.statFile(archive, path);
  await stageCcdt(root, cli, { version, desktop: true, platform: 'win32', arch: 'x64' });
  cpSync(join(root, 'apps/cli/install/desktop-path.ps1'), join(cli, 'desktop-path.ps1'));
  for (const path of [
    'app.asar.unpacked/electron/prepare-ssh.ps1',
    'vendor/pwsh/pwsh.exe',
    'vendor/openssh/ccdt-sshd.exe',
    'vendor/openssh/ssh-keygen.exe',
    'cxdt/node.exe',
    'cxdt/cxdt.cmd',
  ])
    if (!existsSync(join(resources, path))) throw Error('Missing ' + path);
  for (const file of ['LICENSE', 'NOTICE']) cpSync(join(root, file), join(resources, file));
  // Wrap the existing 256px PNG in an ICO directory for Windows shortcuts.
  const icon = readFileSync(join(root, 'apps/desktop/electron/icon.png'));
  const header = Buffer.alloc(22);
  header.writeUInt16LE(1, 2);
  header.writeUInt16LE(1, 4);
  header.writeUInt16LE(1, 10);
  header.writeUInt16LE(32, 12);
  header.writeUInt32LE(icon.length, 14);
  header.writeUInt32LE(22, 18);
  writeFileSync(join(stage, 'cxdt.ico'), Buffer.concat([header, icon]));
  // Remove only installed paths, preserving other files and user profiles.
  const commands = [];
  for (const entry of readdirSync(stage, { recursive: true, withFileTypes: true }).reverse()) {
    const name = relative(stage, join(entry.parentPath, entry.name))
      .replaceAll('/', '\\')
      .replaceAll('$', '$$$$');
    commands.push((entry.isDirectory() ? 'RMDir' : 'Delete') + ' "$INSTDIR\\' + name + '"');
  }
  writeFileSync(join(work, 'remove.nsh'), commands.join('\n'));
  if (online) {
    const [suffix, sha] = nodeRuntimes['win32-x64'];
    const name = 'node-v' + NODE + '-' + suffix;
    manifest.push({ name, url: 'https://nodejs.org/dist/v' + NODE + '/' + name, sha });
    writeFileSync(join(work, 'runtime.json'), JSON.stringify(manifest));
  }
  const installer = join(
    output,
    'Codex-Desk-Tunnel-' + (online ? 'Online-' : '') + 'Setup-' + version + '-x64.exe',
  );
  execFileSync(
    'makensis',
    [
      '-V2',
      ...(online ? ['-DONLINE'] : []),
      '-DVERSION=' + version,
      '-DWORK=' + work,
      '-DOUT=' + installer,
      join(root, 'scripts/windows-cross.nsi'),
    ],
    { stdio: 'inherit' },
  );
  console.log(installer, createHash('sha256').update(readFileSync(installer)).digest('hex'));
} finally {
  rmSync(work, { recursive: true, force: true });
}
