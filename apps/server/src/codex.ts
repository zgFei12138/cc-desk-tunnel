import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import {
  effortSchema,
  type NativeCapabilities,
  type AccountQuota,
  type AccountState,
} from '@cc-desk-tunnel/protocol';
import { CodexRpc, withCodex } from './codex-rpc.ts';
import { deviceTool, invokeDevice } from './codex-device.ts';
import { systemShell } from './device-terms.ts';
import type { ClaudeRun, ClaudeOptions } from './claude.ts';
import { DomainError } from './errors.ts';

const location = (root: string, id: string) => join(root, 'codex-threads', z.uuid().parse(id));
export function threadFor(root: string, id: string) {
  const file = location(root, id);
  return existsSync(file) ? z.uuid().parse(readFileSync(file, 'utf8')) : undefined;
}
export function saveThread(root: string, id: string, threadId: string) {
  const file = location(root, id);
  mkdirSync(join(root, 'codex-threads'), { recursive: true, mode: 0o700 });
  writeFileSync(file + '.new', z.uuid().parse(threadId), { mode: 0o600 });
  renameSync(file + '.new', file);
}

export async function mutateThread(
  executable: string,
  root: string,
  id: string,
  action: 'fork' | 'rename' | 'delete',
  title?: string,
  copyId?: string,
  before?: number,
) {
  const threadId = threadFor(root, id);
  if (!threadId) throw new DomainError('native_context_missing', 'Missing Codex thread');
  await withCodex(executable, root, async (client) => {
    if (action === 'delete') {
      await client.rpc('thread/archive', { threadId });
      rmSync(location(root, id), { force: true });
    } else if (action === 'rename') await client.rpc('thread/name/set', { threadId, name: title });
    else {
      let beforeTurnId;
      if (before !== undefined) {
        const { thread } = await client.rpc('thread/read', { threadId, includeTurns: true });
        if (
          thread.turns.some(
            (t: any) => t.items.filter((i: any) => i.type === 'userMessage').length !== 1,
          )
        )
          throw new Error('Ambiguous turn boundary');
        beforeTurnId = thread.turns[before]?.id;
        if (!beforeTurnId) throw new Error('Missing turn');
      }
      const { thread } = await client.rpc('thread/fork', { threadId, beforeTurnId });
      saveThread(root, copyId!, thread.id);
    }
  });
}

export async function accountState(client: CodexRpc): Promise<AccountState> {
  const { account } = await client.rpc('account/read', { refreshToken: false });
  return {
    loggedIn: !!account,
    login: null,
    authMethod: account?.type,
    email: account?.email ?? undefined,
    subscriptionType: account?.planType,
    organization: account?.workspaceName ?? undefined,
    use: account?.type === 'apiKey' ? 'api-key' : 'subscription',
  };
}
export async function capabilities(client: CodexRpc): Promise<NativeCapabilities> {
  const [account, list] = await Promise.all([
    accountState(client),
    client.rpc('model/list', { limit: 100 }),
  ]);
  return {
    type: 'native.capabilities',
    account: {
      email: account.email,
      subscriptionType: account.subscriptionType,
      apiProvider: 'OpenAI',
    },
    commands: ['compact'],
    models: list.data
      .filter((m: any) => !m.hidden)
      .map((m: any) => ({
        value: m.model,
        displayName: m.displayName,
        description: m.description ?? '',
        resolvedModel: m.model,
        source: 'native',
        supportedEffortLevels: m.supportedReasoningEfforts
          .map((e: any) => e.reasoningEffort)
          .filter((e: string) => effortSchema.safeParse(e).success),
      })),
  };
}
export function quotaOf(snapshot: any): AccountQuota {
  const windows = [snapshot?.primary, snapshot?.secondary].filter(Boolean).map((w) => ({
    name:
      w.windowDurationMins === 300
        ? 'five_hour'
        : w.windowDurationMins === 10080
          ? 'seven_day'
          : w.windowDurationMins + ' min',
    utilization: w.usedPercent,
    resetsAt: w.resetsAt ? new Date(w.resetsAt * 1000).toISOString() : null,
  }));
  return {
    rateLimits: { available: !!windows.length, windows, measuredAt: new Date().toISOString() },
  };
}
export async function runCodex(
  options: ClaudeOptions,
  run: ClaudeRun,
): Promise<'completed' | 'cancelled' | 'failed'> {
  const cwd = join(run.dataDir, 'native', run.nativeRoot);
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const client = new CodexRpc(options.executable, cwd);
  const { input, signal, emit, execution } = run;
  const ids = new Map<string, string>();
  const streamed = new Set<string>();
  const open = new Set<string>();
  const idFor = (key: string) => {
    if (!ids.has(key)) ids.set(key, randomUUID());
    return ids.get(key)!;
  };
  const request = (id: string, name: string, details: string) => {
    if (open.has(id)) return;
    open.add(id);
    emit({ type: 'tool.requested', toolId: id, name, input: details, target: 'Linux' });
  };
  signal.addEventListener('abort', client.abort, { once: true });
  let closed = false;
  try {
    signal.throwIfAborted();
    const version = await client.init();
    const saved = threadFor(run.dataDir, run.sessionId);
    if (run.resume && !saved)
      throw new Error('Codex thread mapping missing. Refusing to start a different conversation.');
    const planning = run.permissionMode === 'plan';
    const developerInstructions = execution
      ? 'This is a CXDT device session. Only use cxdt_exec to read or change files and run commands. Never use the server as fallback. Scripts run in ' +
        (execution.platform === 'win32'
          ? 'pwsh'
          : (execution.shells[0] ?? systemShell(execution.platform))) +
        ' on ' +
        execution.platform +
        ' under ' +
        JSON.stringify(run.projectPath) +
        '. The project is on the device.'
      : 'This is a CXDT server session. Work within your project directory.';
    const settings = {
      cwd,
      ...(execution || planning
        ? {
            config: { features: { shell_tool: false, multi_agent: false }, web_search: 'disabled' },
          }
        : {}),
      model: run.model || options.model,
      approvalPolicy: 'on-request',
      sandbox:
        execution || planning || run.permissionMode !== 'acceptEdits'
          ? 'read-only'
          : 'workspace-write',
      developerInstructions:
        developerInstructions +
        (planning ? ' Only propose a plan. Do not execute commands or edit files.' : ''),
    };
    const result = await (saved
      ? client.rpc('thread/resume', { threadId: saved, ...settings })
      : client.rpc('thread/start', {
          ...settings,
          dynamicTools: execution ? [deviceTool] : [],
          ...((execution || planning) && { environments: [] }),
        }));
    const threadId = z.uuid().parse(result.thread.id);
    if (saved && saved !== threadId) throw new Error('Unexpected Codex thread');
    const effort = run.effort === 'max' ? 'xhigh' : run.effort;
    const inputStream = input.stream();
    const first = (await inputStream.next()).value;
    if (!first) return 'cancelled';
    const text = (message: string) => [{ type: 'text', text: message }];
    const compact = first.message.content === '/compact';
    if (compact && !saved) throw new Error('Nothing to compact');
    const started = compact
      ? await client.rpc('thread/compact/start', { threadId })
      : await client.rpc('turn/start', {
          threadId,
          input: text(String(first.message.content)),
          effort,
          clientUserMessageId: first.uuid,
          ...((execution || planning) && { environments: [] }),
        });
    let turnId: string | undefined = started.turn?.id;
    if (!saved) saveThread(run.dataDir, run.sessionId, threadId);
    emit({
      type: 'native.session',
      nativeSessionId: threadId,
      model: result.model,
      version,
      requestedEffort: run.effort,
      effort,
      requestedPermissionMode: run.permissionMode,
      permissionMode: planning
        ? 'plan'
        : settings.sandbox === 'workspace-write'
          ? 'acceptEdits'
          : 'default',
    });
    input.confirm(first.uuid!);
    void (async () => {
      for await (const next of inputStream) {
        if (closed) break;
        if (!turnId || compact) continue;
        try {
          await client.rpc('turn/steer', {
            threadId,
            expectedTurnId: turnId,
            input: text(String(next.message.content)),
            clientUserMessageId: next.uuid,
          });
          if (!closed) input.confirm(next.uuid!);
        } catch {
          if (!closed)
            emit({
              type: 'native.notice',
              text: 'Codex could not accept the additional message. Please resend.',
            });
        }
      }
    })();
    if (!execution)
      run.controls.interrupt = async () => {
        if (!turnId) throw new Error('No turn');
        await client.rpc('turn/interrupt', { threadId, turnId }, 5000);
      };
    while (true) {
      const { method, id, params: p } = await client.next();
      if (p?.threadId && p.threadId !== threadId) {
        if (id !== undefined)
          client.send({ id, error: { message: 'Unexpected thread', code: -32602 } });
        continue;
      }
      if (id !== undefined) {
        if (
          method === 'item/tool/call' &&
          p.threadId === threadId &&
          p.turnId === turnId &&
          !planning
        ) {
          client.send({ id, result: await invokeDevice(run, p.callId, p.tool, p.arguments) });
        } else if (
          method === 'item/commandExecution/requestApproval' ||
          method === 'item/fileChange/requestApproval'
        ) {
          request(
            p.itemId,
            method.includes('fileChange') ? 'apply_patch' : 'Shell',
            p.command ?? p.reason ?? '',
          );
          const ok =
            !execution &&
            !planning &&
            p.turnId === turnId &&
            (await run.approve(p.itemId, 'approval', { reason: p.reason ?? undefined })).allowed;
          client.send({ id, result: { decision: ok ? 'accept' : 'decline' } });
        } else client.send({ id, error: { message: 'Unsupported CXDT request', code: -32601 } });
        continue;
      }
      switch (method) {
        case 'turn/started':
          turnId ??= p.turn.id;
          break;
        case 'item/agentMessage/delta':
        case 'item/reasoning/summaryTextDelta':
          streamed.add(p.itemId);
          emit({
            type: method.includes('reasoning') ? 'thinking.delta' : 'text.delta',
            messageId: idFor(p.itemId),
            text: p.delta,
          });
          break;
        case 'item/started': {
          const item = p.item;
          if (item.type === 'commandExecution') request(item.id, 'Shell', item.command);
          if (item.type === 'fileChange')
            request(item.id, 'apply_patch', JSON.stringify(item.changes));
          if (item.type === 'mcpToolCall')
            request(item.id, item.server + '/' + item.tool, JSON.stringify(item.arguments));
          break;
        }
        case 'item/completed': {
          const item = p.item;
          if (item.type === 'agentMessage' && !streamed.has(item.id) && item.text)
            emit({ type: 'text.delta', messageId: idFor(item.id), text: item.text });
          if (item.type === 'contextCompaction')
            emit({ type: 'native.compact', trigger: 'codex', previousTokens: null });
          if (open.delete(item.id))
            emit({
              type: 'tool.result',
              toolId: item.id,
              status:
                item.status === 'completed'
                  ? 'completed'
                  : item.status === 'declined'
                    ? 'denied'
                    : 'failed',
              exitCode: item.exitCode ?? null,
              output: (
                item.aggregatedOutput ?? JSON.stringify(item.result ?? item.error ?? '')
              ).slice(0, 128000),
            });
          break;
        }
        case 'account/rateLimits/updated':
          run.quota?.(quotaOf(p.rateLimits));
          break;
        case 'thread/tokenUsage/updated': {
          const { last, total, modelContextWindow: windowTokens } = p.tokenUsage;
          const measuredAt = new Date().toISOString();
          emit({
            type: 'native.metrics',
            context: windowTokens
              ? {
                  usedTokens: last.totalTokens,
                  windowTokens,
                  percentage: (last.totalTokens * 100) / windowTokens,
                  model: result.model,
                  categories: [],
                  measuredAt,
                }
              : null,
            usage: {
              inputTokens: Math.max(0, total.inputTokens - total.cachedInputTokens),
              cacheReadTokens: total.cachedInputTokens,
              outputTokens: total.outputTokens,
              cacheWriteTokens: 0,
              costUsd: null,
              measuredAt,
            },
          });
          break;
        }
        case 'turn/completed':
          if (turnId && p.turn.id !== turnId) break;
          if (p.turn.status === 'failed')
            throw new Error(p.turn.error?.message ?? 'Codex turn failed');
          emit({ type: 'native.context', nativeSessionId: threadId, persisted: true });
          return p.turn.status === 'interrupted' ? 'cancelled' : 'completed';
      }
    }
  } catch (error) {
    if (signal.aborted) return 'cancelled';
    emit({
      type: 'run.error',
      code: 'codex_failed',
      message: error instanceof Error ? error.message : 'Codex error',
    });
    return 'failed';
  } finally {
    closed = true;
    input.close();
    run.controls.interrupt = undefined;
    for (const toolId of open)
      emit({ type: 'tool.result', toolId, status: 'cancelled', output: '', exitCode: null });
    signal.removeEventListener('abort', client.abort);
    await client.close();
  }
}
