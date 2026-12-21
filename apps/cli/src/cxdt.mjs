import { createInterface } from 'node:readline';
import { stripVTControlCharacters } from 'node:util';
import { subscribe } from './agent.mjs';

// Device sessions need the exact same tool host and ownership checks as a desktop session.
// Do not launch a second writer or hand a remote project to a local shell.
export async function chat(service, sessionId, input, output) {
  const line = createInterface({ input, output });
  const streamed = new Set(),
    tools = new Map(),
    approvals = new Map();
  let result = { how: 'exited', code: 0 };
  const clean = (s) =>
    stripVTControlCharacters(String(s)).replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '');
  const write = (s) => output.write(clean(s));
  const show = ({ runId, payload: p }, past = false) => {
    switch (p.type) {
      case 'message.user':
        if (past) write('\n> ' + p.text + '\n');
        break;
      case 'text.delta':
        write(p.text);
        break;
      case 'tool.requested':
        tools.set(p.toolId, p);
        break;
      case 'approval.requested':
        approvals.set(p.approvalId, { runId, ...p });
        break;
      case 'approval.resolved':
        approvals.delete(p.approvalId);
        break;
      case 'run.error':
        write('\n' + p.message + '\n');
        break;
      case 'tool.result':
        if (!past) write('\n' + p.status + ' ' + p.output.slice(-1500) + '\n');
        break;
      case 'run.status':
        if (!past && ['failed', 'cancelled', 'completed'].includes(p.status)) write('\n> ');
        break;
    }
  };
  const ask = () => {
    const pending = approvals.values().next().value;
    if (!pending) return;
    const tool = tools.get(pending.toolId);
    write(
      '\n' +
        (pending.reason ?? '') +
        '\n' +
        (tool?.input ?? 'Approval details unavailable') +
        '\n/yes  /no\n> ',
    );
  };
  const lost = () => {
    result = { how: 'lost' };
    line.close();
  };
  const listen = (msg) => {
    if (msg.type === 'session.detached' && msg.sessionId === sessionId) {
      result = { how: 'taken' };
      line.close();
    }
    if (
      msg.type === 'session.fragment' &&
      msg.sessionId === sessionId &&
      msg.payload.type === 'text.delta'
    ) {
      streamed.add(msg.payload.messageId);
      write(msg.payload.text);
      return;
    }
    if (msg.type !== 'session.event' || msg.event.sessionId !== sessionId) return;
    if (msg.event.payload.type === 'text.delta' && streamed.delete(msg.event.payload.messageId))
      return;
    show(msg.event);
    if (['approval.requested', 'approval.resolved'].includes(msg.event.payload.type)) ask();
  };
  service.once('end', lost);
  try {
    const snapshot = await subscribe(service, sessionId, true);
    write('CXDT · Codex   /stop   /exit\n');
    for (const e of snapshot.events) show(e, true);
    service.on('message', listen);
    write('\n> ');
    ask();
    for await (const text of line) {
      const active = service.sessions.get(sessionId)?.activeRun;
      const pending = approvals.values().next().value;
      if (text === '/exit') break;
      if (!text.trim()) continue;
      try {
        if (text === '/stop') {
          if (active) await service.request({ type: 'run.cancel', sessionId, runId: active.id });
        } else if (text === '/yes' || text === '/no') {
          if (pending)
            await service.request({
              type: 'approval.reply',
              sessionId,
              runId: pending.runId,
              approvalId: pending.approvalId,
              allowed: text === '/yes' && tools.has(pending.toolId),
            });
        } else if (pending) ask();
        else await service.request({ type: 'message.send', sessionId, text });
      } catch (error) {
        write('\n' + error.message + '\n> ');
      }
    }
    return result;
  } finally {
    service.off('message', listen);
    service.off('end', lost);
    line.close();
  }
}
