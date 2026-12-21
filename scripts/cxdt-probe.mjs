// Linux, Node 24. No API key, existing Codex profile or real device required.
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { createInterface } from 'node:readline';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { promisify, stripVTControlCharacters } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import ssh2 from 'ssh2';
import { WebSocket, WebSocketServer } from 'ws';
import { Tunnel, sshConfig } from '../apps/server/src/tunnel.ts';
import { playDevice, accept } from '../apps/server/test/fixtures/carrier.ts';

const binary = process.env.CXDT_CODEX || 'codex';
const loopback = '127.0.0.1';

async function device(t, root) {
  const tunnel = new Tunnel({}, root, randomUUID(), () => assert.fail('lost tunnel'));
  await tunnel.start();
  const wss = new WebSocketServer({ host: loopback, port: 0 });
  t.after(async () => {
    await tunnel.close();
    for (const client of wss.clients) client.terminate();
    wss.close();
  });
  await once(wss, 'listening');
  wss.once('connection', (ws) => tunnel.attachCarrier(ws));
  const carrier = playDevice(new WebSocket('ws://' + loopback + ':' + wss.address().port));
  await carrier.ready;

  for (const name of ['host', 'identity']) {
    await promisify(execFile)('ssh-keygen', [
      '-q',
      '-t',
      'ed25519',
      '-N',
      '',
      '-f',
      join(root, name),
    ]);
  }
  const pub = ssh2.utils.parseKey(readFileSync(join(root, 'identity.pub')));
  const host = readFileSync(join(root, 'host.pub'), 'utf8').trim();
  const cfg = sshConfig(root, tunnel.port, 'probe', host, process.platform, 5, 'linux');
  writeFileSync(join(root, 'known_hosts'), cfg.knownHosts);
  writeFileSync(join(root, 'config'), cfg.config);
  const target = join(root, 'device', 'marker');
  const writes = [];
  // Only the test operation exists. Never interpret the supplied string as a shell command.
  const server = new ssh2.Server({ hostKeys: [readFileSync(join(root, 'host'))] }, (client) => {
    client.on('error', () => {});
    client.on('authentication', (auth) => {
      if (
        auth.method === 'publickey' &&
        auth.username === 'probe' &&
        auth.key.data.equals(pub.getPublicSSH()) &&
        (!auth.signature || pub.verify(auth.blob, auth.signature) === true)
      )
        auth.accept();
      else auth.reject();
    });
    client.on('ready', () =>
      client.on('session', (open) => {
        open().on('exec', (start, reject, { command }) => {
          if (command !== 'write-marker') return reject();
          const channel = start();
          writes.push(command);
          writeFileSync(target, 'written');
          channel.write('device-ok\n');
          channel.exit(0);
          channel.end();
        });
      }),
    );
  });
  carrier.session.on('stream', (stream) => server.injectSocket(accept(stream)));
  return { target, writes };
}

// A scripted Responses API peer. The app-server decides how to invoke tools,
// request approval, persist history and translate model output to UI events.
async function responses(t) {
  const queue = [];
  const inputs = [];
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    inputs.push(payload.input);
    const output = queue.shift();
    if (!output) return res.writeHead(400).end('unexpected request');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type, data) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    const id = 'resp_' + randomUUID();
    emit('response.created', { response: { id, status: 'in_progress' } });
    if (output.hold) return;
    const item =
      output.patch || output.cmd
        ? {
            type: 'function_call',
            id: 'fc_' + id,
            name: 'exec_command',
            call_id: 'call_' + id,
            arguments: JSON.stringify(
              output.patch
                ? { cmd: "apply_patch <<'PATCH'\n" + output.patch + 'PATCH', login: false }
                : {
                    cmd: output.cmd,
                    login: false,
                    sandbox_permissions: 'require_escalated',
                    justification: 'Test the isolated CXDT marker device?',
                  },
            ),
          }
        : { type: 'message', id: 'msg_' + id, role: 'assistant', content: [] };
    emit('response.output_item.added', { output_index: 0, item });
    if (output.text) {
      for (const delta of [output.text.slice(0, 2), output.text.slice(2)])
        emit('response.output_text.delta', {
          output_index: 0,
          item_id: item.id,
          content_index: 0,
          delta,
        });
      item.content.push({ type: 'output_text', text: output.text });
    }
    emit('response.output_item.done', { output_index: 0, item });
    emit('response.completed', { response: { id, status: 'completed', output: [item] } });
    res.end();
  });
  server.listen(0, loopback);
  await once(server, 'listening');
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  return { queue, inputs, url: 'http://' + loopback + ':' + server.address().port + '/v1' };
}

function connect(t, options) {
  const child = spawn(binary, ['app-server', '--listen', 'stdio://'], options);
  let seq = 0,
    stderr = '';
  const events = [];
  child.stderr.on('data', (chunk) => (stderr = (stderr + chunk).slice(-1200)));
  createInterface({ input: child.stdout }).on('line', (line) => events.push(JSON.parse(line)));
  const send = (msg) => child.stdin.write(JSON.stringify(msg) + '\n');
  async function take(check, label) {
    for (let i = 0; i < 600; i++) {
      const index = events.findIndex(check);
      if (index >= 0) return events.splice(index, 1)[0];
      if (child.exitCode !== null) break;
      await delay(20);
    }
    throw Error(label + ' missing: ' + events.map((e) => e.method).slice(-15) + ' ' + stderr);
  }
  async function rpc(method, params = {}) {
    const id = ++seq;
    send({ id, method, params });
    const response = await take((e) => !e.method && e.id === id, method);
    if (response.error) throw Error(method + ': ' + response.error.message);
    return response.result;
  }
  async function stop() {
    if (child.exitCode !== null || child.signalCode) return;
    const closed = once(child, 'close');
    child.stdin.end();
    const timeout = setTimeout(() => child.kill(), 2000);
    await closed;
    clearTimeout(timeout);
  }
  t.after(stop);
  return { rpc, send, stop, events, next: (method) => take((e) => e.method === method, method) };
}

async function terminal(options, threadId) {
  const pty = await import('node-pty');
  const terminal = pty.spawn(
    binary,
    ['--no-daemon', 'resume', '--no-alt-screen', threadId, 'Terminal follow-up'],
    {
      ...options,
      cols: 110,
      rows: 32,
      env: { ...options.env, TERM: 'xterm-256color', CODEX_NO_UPDATE: '1' },
    },
  );
  let screen = '',
    exited = false;
  terminal.onExit(() => (exited = true));
  terminal.onData((chunk) => {
    if (chunk.includes('\x1b[6n')) terminal.write('\x1b[1;1R');
    screen += chunk;
  });
  try {
    for (let i = 0; i < 150; i++) {
      await delay(100);
      const plain = stripVTControlCharacters(screen);
      if (plain.includes('tui-reply')) {
        terminal.write('\x03');
        await delay(250);
        terminal.write('\x03');
        for (let j = 0; j < 50 && !exited; j++) await delay(100);
        assert.ok(exited);
        return;
      }
      if (exited) break;
    }
    throw Error('TUI did not reply: ' + stripVTControlCharacters(screen).slice(-1000));
  } finally {
    if (!exited) terminal.kill();
  }
}

async function boot(t, options) {
  const app = connect(t, options);
  await app.rpc('initialize', { clientInfo: { name: 'cxdt_probe', version: '0.1.0' } });
  app.send({ method: 'initialized' });
  return app;
}

test('Codex migration probe', { timeout: 90000 }, async (t) => {
  const root = mkdtempSync(join(tmpdir(), 'cxdt-'));
  // Cleanup must run after app-server releases its writer locks.
  process.once('exit', () => rmSync(root, { force: true, recursive: true }));
  assert.match(root, /^[a-zA-Z0-9_./-]+$/);
  const cwd = join(root, 'server');
  const home = join(root, 'home');
  for (const dir of [join(root, 'tmp'), home, cwd, join(root, 'device')]) mkdirSync(dir);
  const options = {
    cwd,
    env: {
      HOME: home,
      CODEX_HOME: home,
      TMPDIR: join(root, 'tmp'),
      PATH: process.env.PATH,
      LANG: 'C.UTF-8',
    },
  };
  const { stdout } = await promisify(execFile)(binary, ['--version'], options);
  t.diagnostic(stdout.trim());
  const { queue, inputs, url } = await responses(t);
  writeFileSync(
    join(home, 'config.toml'),
    `
model = "gpt-5.4"
model_provider = "fixture"
check_for_update_on_startup = false
[projects."${cwd}"]
trust_level = "trusted"
[model_providers.fixture]
name = "CXDT fixture"
base_url = "${url}"
wire_api = "responses"
`,
  );
  const { target, writes } = await device(t, root);
  const local = join(cwd, 'marker');
  writeFileSync(local, 'unchanged');
  writeFileSync(target, 'unchanged');
  const app = await boot(t, options);
  const settings = {
    cwd,
    approvalPolicy: 'on-request',
    sandbox: 'read-only',
    developerInstructions: 'CXDT test device only',
  };
  const account = await app.rpc('account/read', { refreshToken: false });
  assert.equal(account.account, null);
  const { thread } = await app.rpc('thread/start', settings);
  const threadId = thread.id;
  const start = (text) => app.rpc('turn/start', { threadId, input: [{ type: 'text', text }] });
  const cmd = 'ssh -F ' + join(root, 'config') + ' device write-marker';
  for (const decision of ['decline', 'accept']) {
    queue.push({ cmd }, { text: 'done-' + decision });
    const { turn } = await start('Test ' + decision);
    const approval = await app.next('item/commandExecution/requestApproval');
    assert.equal(approval.params.threadId, threadId);
    assert.equal(approval.params.turnId, turn.id);
    assert.ok(approval.params.command.includes(cmd));
    assert.equal(approval.params.cwd, cwd);
    assert.equal(writes.length, 0);
    app.send({ id: approval.id, result: { decision } });
    const end = await app.next('turn/completed');
    assert.equal(end.params.turn.status, 'completed');
    const deltas = app.events.filter(
      (e) => e.method === 'item/agentMessage/delta' && e.params.turnId === turn.id,
    );
    assert.equal(deltas.map((e) => e.params.delta).join(''), 'done-' + decision);
    const accepted = decision === 'accept';
    assert.equal(writes.length, accepted ? 1 : 0);
    assert.equal(readFileSync(target, 'utf8'), accepted ? 'written' : 'unchanged');
    assert.equal(readFileSync(local, 'utf8'), 'unchanged');
    assert.match(inputs.at(-1).at(-1).output, accepted ? /device-ok/ : /rejected by user/i);
    t.diagnostic(decision + ' verified, device writes: ' + writes.length);
  }
  assert.ok(JSON.stringify(inputs[0]).includes(settings.developerInstructions));
  await app.rpc('thread/name/set', { threadId, name: 'CXDT test' });
  const second = await boot(t, options);
  await assert.rejects(second.rpc('thread/resume', { threadId, ...settings }), /active writer/);
  t.diagnostic('second writer rejected');
  const release = await app.rpc('thread/unsubscribe', { threadId });
  assert.equal(release.status, 'unsubscribed');
  await delay(500);
  try {
    await second.rpc('thread/resume', { threadId, ...settings });
    t.diagnostic('writer handoff after unsubscribe succeeded');
  } catch (e) {
    assert.match(e.message, /active writer/);
    t.diagnostic('unsubscribe alone did not release writer');
  }
  await second.stop();
  await app.stop();
  queue.push({ text: 'cli-reply' });
  const cli = execFile(
    binary,
    ['exec', 'resume', '--skip-git-repo-check', '--json', threadId, 'CLI follow-up'],
    { ...options, timeout: 20000 },
  );
  cli.stdin.end();
  let output = '';
  cli.stdout.on('data', (buf) => (output += buf));
  cli.stderr.on('data', (buf) => (output += buf));
  const [status] = await once(cli, 'close');
  assert.equal(status, 0, output.slice(-900));
  assert.match(output, /cli-reply/);
  assert.ok(JSON.stringify(inputs.at(-1)).includes('done-accept'));
  queue.push({ text: 'tui-reply' });
  await terminal(options, threadId);
  assert.ok(
    inputs.some(
      (input) =>
        input.at(-1)?.content?.[0]?.text === 'Terminal follow-up' &&
        JSON.stringify(input).includes('cli-reply'),
    ),
  );
  const again = await boot(t, options);
  const resumed = await again.rpc('thread/resume', { ...settings, threadId });
  assert.equal(resumed.thread.id, threadId);
  assert.ok(JSON.stringify(resumed.thread.turns).includes('tui-reply'));
  t.diagnostic('app-server → exec resume → interactive TUI → restarted app-server verified');
  const fork = await again.rpc('thread/fork', { threadId, ...settings });
  assert.notEqual(fork.thread.id, threadId);
  assert.ok(JSON.stringify(fork.thread.turns).includes('cli-reply'));
  // Negative control: a relative native edit targets the app-server workspace.
  queue.push(
    {
      patch:
        '*** Begin Patch\n*** Update File: marker\n@@\n-unchanged\n+server-edit\n*** End Patch\n',
    },
    { text: 'edit-reply' },
  );
  await again.rpc('turn/start', {
    threadId: fork.thread.id,
    input: [{ type: 'text', text: 'edit marker' }],
    sandboxPolicy: { type: 'readOnly', networkAccess: false },
  });
  const fileApproval = await again.next('item/fileChange/requestApproval');
  assert.equal(fileApproval.params.threadId, fork.thread.id);
  assert.equal(readFileSync(local, 'utf8'), 'unchanged');
  again.send({ id: fileApproval.id, result: { decision: 'accept' } });
  const patched = await again.next('turn/completed');
  assert.equal(patched.params.turn.status, 'completed');
  assert.equal(readFileSync(local, 'utf8').trim(), 'server-edit');
  assert.equal(readFileSync(target, 'utf8'), 'written');
  t.diagnostic('native relative apply_patch edited only the server copy');
  queue.push({ hold: true });
  const { turn } = await again.rpc('turn/start', {
    threadId,
    input: [{ type: 'text', text: 'hold' }],
  });
  for (let i = 0; queue.length && i < 100; i++) await delay(20);
  assert.equal(queue.length, 0);
  const steer = await again.rpc('turn/steer', {
    threadId,
    expectedTurnId: turn.id,
    input: [{ type: 'text', text: 'follow-up' }],
  });
  assert.equal(steer.turnId, turn.id);
  await again.rpc('turn/interrupt', { threadId, turnId: turn.id });
  const end = await again.next('turn/completed');
  assert.equal(end.params.turn.status, 'interrupted');
  t.diagnostic('fork, steer and interrupt verified');
});
