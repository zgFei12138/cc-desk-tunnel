import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { EventEmitter, on } from 'node:events';
import { DomainError } from './errors.ts';

// Requests travel both ways. Codex can reuse one of the client's numeric IDs for an approval.
type Id = string | number;
// The wire types are versioned by the CLI. Validate fields used as paths, commands or protocol events at the boundary.
export type Packet = {
  id?: Id;
  method?: string;
  params?: any;
  result?: any;
  error?: { message: string; code: number };
};

export class CodexRpc {
  private child;
  private sequence = 0;
  private pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (error: Error) => void }
  >();
  private bus = new EventEmitter();
  private closed: Promise<void>;
  private failure?: Error;
  private stream;
  constructor(executable: string, cwd: string) {
    this.child = spawn(executable, ['app-server', '--listen', 'stdio://'], {
      cwd,
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    this.stream = on(this.bus, 'message');
    this.closed = new Promise<void>((resolve) =>
      this.child.once('close', () => {
        this.fail(new Error('Codex App Server exited'));
        resolve();
      }),
    );
    this.child.on('error', (e) => this.fail(e));
    this.child.stdin.on('error', (e) => this.fail(e));
    createInterface({ input: this.child.stdout }).on('line', (line) => {
      let packet: Packet;
      try {
        packet = JSON.parse(line);
      } catch {
        this.fail(new Error('Invalid Codex frame'));
        return;
      }
      if (packet.method) {
        this.bus.emit('message', packet);
        return;
      }
      if (typeof packet.id !== 'number') return;
      const reply = this.pending.get(packet.id);
      if (!reply) return;
      this.pending.delete(packet.id);
      if (packet.error) reply.reject(new DomainError('codex_rpc', packet.error.message));
      else reply.resolve(packet.result);
    });
  }
  private fail(error: Error) {
    if (this.failure) return;
    this.failure = error;
    for (const entry of this.pending.values()) entry.reject(error);
    this.pending.clear();
    this.bus.emit('message', null);
  }
  send(packet: Packet) {
    if (!this.failure) this.child.stdin.write(JSON.stringify(packet) + '\n');
  }
  rpc(method: string, params: object = {}, timeout = 30000): Promise<any> {
    if (this.failure) return Promise.reject(this.failure);
    const id = ++this.sequence;
    const result = new Promise<any>((resolve, reject) => this.pending.set(id, { resolve, reject }));
    const timer = setTimeout(() => {
      this.pending.get(id)?.reject(new Error('Codex timeout: ' + method));
      this.pending.delete(id);
    }, timeout);
    this.send({ id, method, params });
    return result.finally(() => clearTimeout(timer));
  }
  async init() {
    const hello = await this.rpc('initialize', {
      clientInfo: { name: 'cxdt', version: '0.1.0' },
      capabilities: { experimentalApi: true },
    });
    this.send({ method: 'initialized' });
    return hello.userAgent as string;
  }
  async next(): Promise<Packet> {
    const packet = (await this.stream.next()).value?.[0];
    if (!packet) throw this.failure ?? new Error('Codex disconnected');
    return packet;
  }
  abort = () => {
    this.fail(new Error('Cancelled'));
    this.child.kill();
  };
  async close() {
    this.child.stdin.end();
    const stop = setTimeout(() => this.child.kill(), 1800);
    const force = setTimeout(() => this.child.kill('SIGKILL'), 4500);
    await this.closed;
    clearTimeout(stop);
    clearTimeout(force);
    await this.stream.return?.();
  }
}

export async function withCodex<T>(
  executable: string,
  cwd: string,
  task: (client: CodexRpc) => Promise<T>,
) {
  const client = new CodexRpc(executable, cwd);
  try {
    await client.init();
    return await task(client);
  } finally {
    await client.close();
  }
}
