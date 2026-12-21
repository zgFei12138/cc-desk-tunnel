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
  const server = markerServer(root, pub, writes, target);
  carrier.session.on('stream', (stream) => server.injectSocket(accept(stream)));
  return { target, writes };
}
function markerServer(root, pub, writes, target) {
  return new ssh2.Server({ hostKeys: [readFileSync(join(root, 'host'))] }, (client) => {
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
          if (command === 'exec "$CC_DESK_TUNNEL_SHELL" -s') {
            const channel = start();
            let script = '';
            channel.on('data', (part) => (script += part));
            channel.on('end', () => {
              const probe = script === 'echo CC_DESK_TUNNEL_SSH_READY\n';
              if (!probe) {
                writes.push(script);
                writeFileSync(target, 'written');
              }
              channel.write(probe ? 'CC_DESK_TUNNEL_SSH_READY\n' : 'device-ok\n');
              channel.exit(0);
              channel.end();
            });
            return;
          }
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
}

// A scripted Responses API peer. The app-server decides how to invoke tools,
// request approval, persist history and translate model output to UI events.
async function responses(t) {
  const queue = [];
  const inputs = [],
    catalogs = [];
  const server = createServer(async (req, res) => {
    if (!req.url.endsWith('/responses')) return res.writeHead(404).end();
    let body = '';
    for await (const chunk of req) body += chunk;
    const payload = JSON.parse(body);
    inputs.push(payload.input);
    catalogs.push(payload.tools?.map((t) => t.name));
    const output = queue.shift();
    if (!output) return res.writeHead(400).end('unexpected request');
    res.writeHead(200, { 'Content-Type': 'text/event-stream' });
    const emit = (type, data) =>
      res.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...data }) + '\n\n');
    const id = 'resp_' + randomUUID();
    emit('response.created', { response: { id, status: 'in_progress' } });
    if (output.hold) return;
    const item =
      output.patch || output.cmd || output.script
        ? {
            type: 'function_call',
            id: 'fc_' + id,
            name: output.script ? 'cxdt_exec' : 'exec_command',
            call_id: 'call_' + id,
            arguments: JSON.stringify(
              output.script
                ? { script: output.script }
                : output.patch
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
  return {
    queue,
    inputs,
    catalogs,
    url: 'http://' + loopback + ':' + server.address().port + '/v1',
  };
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
        for (let j = 0; j < 100 && !exited; j++) {
          if (j === 20 || j === 24) terminal.write('\x03');
          await delay(100);
        }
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

import { PassThrough } from 'node:stream';
import { Service } from '../apps/cli/src/connection.mjs';
import { chat } from '../apps/cli/src/cxdt.mjs';
import { createProxyServer } from '../apps/server/src/server.ts';
import { serverMessageSchema, PROTOCOL_VERSION } from '@cc-desk-tunnel/protocol';
test(
  'CXDT service: exclusive WebSocket handoff, Codex persistence and SSH',
  { timeout: 90000 },
  async (t) => {
    const root = mkdtempSync(join(tmpdir(), 'cxdt-service-'));
    const home = join(root, 'home');
    mkdirSync(home);
    mkdirSync(join(root, 'tmp'));
    const { queue, inputs, catalogs, url: base } = await responses(t);
    writeFileSync(
      join(home, 'config.toml'),
      `
model="gpt-5.4"
model_provider="fixture"
check_for_update_on_startup=false
[model_providers.fixture]
name="CXDT fixture"
base_url="${base}"
wire_api="responses"
`,
    );
    const quote = (value) => "'" + value.replaceAll("'", "'\\''") + "'";
    const executable = join(root, 'fixture');
    writeFileSync(
      executable,
      `#!/bin/sh
exec env -i PATH="$PATH" HOME=${quote(home)} CODEX_HOME=${quote(home)} TMPDIR=${quote(join(root, 'tmp'))} ${quote(binary)} "$@"
`,
      { mode: 0o700 },
    );
    const token = randomUUID();
    const service = createProxyServer({
      dataDir: join(root, 'data'),
      reverseProxy: true,
      tunnel: {},
      token,
      claude: { executable, codex: true },
      maxRuns: 3,
      files: false,
    });
    const url = (await service.listen(0)).replace('http', 'ws') + '/ws';
    const sockets = [];
    let channel;
    t.after(async () => {
      channel?.session.destroy();
      await service.close();
      for (const socket of sockets) socket.terminate();
      rmSync(root, { recursive: true, force: true });
    });
    async function open(tunnel) {
      const socket = new WebSocket(url);
      sockets.push(socket);
      const events = [];
      socket.on('message', (raw) =>
        events.push(serverMessageSchema.parse(JSON.parse(raw.toString()))),
      );
      const send = (data) => socket.send(JSON.stringify(data));
      const take = async (type, check = () => true) => {
        for (let i = 0; i < 750; i++) {
          const at = events.findIndex((e) => e.type === type && check(e));
          if (at >= 0) return events.splice(at, 1)[0];
          await delay(20);
        }
        throw Error(
          type +
            ' missing ' +
            JSON.stringify(events.map((e) => e.event?.payload ?? e.code ?? e.type)).slice(-2000) +
            ' ' +
            JSON.stringify(catalogs),
        );
      };
      const request = async (type, data = {}) => {
        const requestId = randomUUID();
        send({ type, requestId, ...data });
        return take('response', (r) => r.requestId === requestId);
      };
      await once(socket, 'open');
      send({
        type: 'auth',
        deviceName: 'device',
        token,
        protocolVersion: PROTOCOL_VERSION,
        tunnel,
      });
      send({ type: 'device', id: randomUUID(), platform: 'linux' });
      assert.equal((await take('ready')).adapter, 'codex');
      return {
        send,
        take,
        request,
        event: (name, status) =>
          take(
            'session.event',
            (e) => e.event.payload.type === name && (!status || e.event.payload.status === status),
          ).then((e) => e.event),
      };
    }
    const a = await open(true),
      b = await open(false);
    const config = join(home, 'config.toml');
    const fixture = readFileSync(config, 'utf8');
    writeFileSync(config, 'check_for_update_on_startup=false\ncli_auth_credentials_store="file"\n');
    const key = 'sk-test-' + randomUUID();
    assert.ok((await a.request('account.apiKey', { key })).ok);
    const account = await a.take('account.state');
    assert.ok(account.loggedIn, JSON.stringify(account));
    assert.equal(account.authMethod, 'apiKey');
    assert.ok(!JSON.stringify(account).includes(key));
    assert.ok((await b.request('account.status')).ok);
    assert.equal((await b.take('account.state', (msg) => msg.loggedIn)).authMethod, 'apiKey');
    assert.ok((await a.request('account.logout')).ok);
    await a.take('account.state', (msg) => !msg.loggedIn);
    writeFileSync(config, fixture);
    const offer = await a.take('tunnel.offer');
    const carrier = new WebSocket(url);
    sockets.push(carrier);
    channel = playDevice(carrier, { ...offer, type: 'tunnel.carrier' });
    for (const file of ['identity', 'host'])
      await promisify(execFile)('ssh-keygen', [
        '-q',
        '-t',
        'ed25519',
        '-N',
        '',
        '-f',
        join(root, file),
      ]);
    const writes = [];
    const ssh = markerServer(
      root,
      ssh2.utils.parseKey(readFileSync(join(root, 'identity.pub'))),
      writes,
      join(root, 'marker'),
    );
    channel.session.on('stream', (stream) => ssh.injectSocket(accept(stream)));
    await channel.ready;
    a.send({
      type: 'tunnel.credentials',
      connectionId: offer.connectionId,
      username: 'probe',
      privateKey: readFileSync(join(root, 'identity'), 'utf8'),
      hostPublicKey: readFileSync(join(root, 'host.pub'), 'utf8').split(' ').slice(0, 2).join(' '),
      shells: ['bash'],
    });
    await a.take('tunnel.ready');
    const { sessionId } = await a.request('session.create', {
      title: 'remote',
      projectPath: '/project 甲',
    });
    assert.ok(sessionId);
    assert.equal((await b.request('session.subscribe', { sessionId })).code, 'session_occupied');
    assert.equal((await a.request('session.status', { sessionId })).ok, true);
    for (const allowed of [false, true]) {
      const owner = allowed ? b : a;
      queue.push({ script: 'write-marker' }, { text: allowed ? 'accepted' : 'declined' });
      const started = await owner.request('message.send', { sessionId, text: 'test ' + allowed });
      assert.ok(started.ok, JSON.stringify(started));
      const {
        runId,
        payload: { approvalId },
      } = await owner.event('approval.requested');
      assert.deepEqual(writes, []);
      if (!allowed) {
        assert.ok((await b.request('session.subscribe', { sessionId, takeover: true })).ok);
        await a.take('session.detached');
        assert.equal(
          (await a.request('approval.reply', { sessionId, runId, approvalId, allowed: true })).code,
          'session_occupied',
        );
      }
      const response = await b.request('approval.reply', { sessionId, runId, approvalId, allowed });
      assert.ok(response.ok, JSON.stringify(response));
      await b.event('run.status', 'completed');
      assert.ok(catalogs.at(-1).includes('cxdt_exec'), JSON.stringify(catalogs));
      assert.ok(!catalogs.at(-1).includes('exec_command'), JSON.stringify(catalogs));
      if (!allowed) assert.deepEqual(writes, []);
    }
    assert.deepEqual(writes, ["cd -- '/project 甲' || exit 1\nwrite-marker\n"]);
    assert.match(JSON.stringify(inputs.at(-1)), /device-ok/);
    assert.match(JSON.stringify(inputs.at(-1)), /declined/);
    const local = (await a.request('server.session.create', { title: 'local' })).sessionId;
    assert.ok(local);
    assert.equal(
      (await b.request('message.send', { sessionId: local, text: 'blocked' })).code,
      'session_occupied',
    );
    queue.push({ hold: true });
    assert.ok((await a.request('message.send', { sessionId: local, text: 'interrupt this' })).ok);
    const started = await a.take(
      'session.event',
      (m) => m.event.sessionId === local && m.event.payload.type === 'native.session',
    );
    for (let i = 0; i < 250 && queue.length; i++) await delay(20);
    assert.equal(queue.length, 0);
    assert.ok(!catalogs.at(-1).includes('cxdt_exec'));
    assert.ok((await a.request('run.cancel', { sessionId: local, runId: started.event.runId })).ok);
    await a.event('run.status', 'cancelled');
    const cli = new Service();
    cli.bridge = { url, close: () => {} };
    await cli.open(token, randomUUID());
    sockets.push(cli.socket);
    const input = new PassThrough(),
      output = new PassThrough();
    let printed = '';
    output.on('data', (data) => (printed += data));
    const chatting = chat(cli, sessionId, input, output);
    await b.take('session.detached');
    for (let i = 0; i < 250 && !printed.includes('CXDT'); i++) await delay(20);
    queue.push({ text: 'cli-streaming-reply' });
    input.write('hello from cli\n');
    for (let i = 0; i < 750 && !printed.includes('cli-streaming-reply'); i++) await delay(20);
    assert.match(printed, /cli-streaming-reply/);
    await delay(250);
    assert.equal(printed.split('cli-streaming-reply').length, 2);
    assert.ok((await b.request('session.subscribe', { sessionId, takeover: true })).ok);
    assert.equal((await chatting).how, 'taken');
    await cli.close();
    t.diagnostic('interactive CLI streaming and handoff passed');
    t.diagnostic(
      'isolated dummy key, two turns, pinned device SSH, approvals, exclusive handoff, resume and server cancellation passed',
    );
  },
);
