import { spawn } from 'node:child_process';
import { z } from 'zod';
import { systemShell } from './device-terms.ts';
import type { ClaudeRun } from './claude.ts';
import { program } from './tunnel.ts';

export const deviceTool = {
  type: 'function',
  name: 'cxdt_exec',
  description:
    'Run a script on the session device from the project directory. Use for all file reads, edits and commands. Each call needs user approval.',
  inputSchema: {
    type: 'object',
    properties: { script: { type: 'string' } },
    required: ['script'],
    additionalProperties: false,
  },
};
const args = z
  .object({
    script: z
      .string()
      .min(1)
      .max(128000)
      .refine((s) => !s.includes('\0')),
  })
  .strict();
export function deviceScript(platform: string, project: string, script: string) {
  if (!project || /[\0\r\n]/.test(project)) throw new Error('Invalid device project directory');
  return platform === 'win32'
    ? "$ErrorActionPreference='Stop'\nSet-Location -LiteralPath '" +
        project.replaceAll("'", "''") +
        "' -ErrorAction Stop\n" +
        script +
        '\n'
    : "cd -- '" + project.replaceAll("'", "'\\''") + "' || exit 1\n" + script + '\n';
}

export async function invokeDevice(run: ClaudeRun, toolId: string, tool: string, input: unknown) {
  const reply = (success: boolean, text: string) => ({
    success,
    contentItems: [{ type: 'inputText', text }],
  });
  const parsed = args.safeParse(input);
  if (!run.execution || !run.ssh || tool !== deviceTool.name || !parsed.success)
    return reply(false, 'Invalid device tool request. No command executed.');
  const shell =
    run.execution.platform === 'win32'
      ? 'pwsh'
      : (run.execution.shells[0] ?? systemShell(run.execution.platform));
  const script = deviceScript(run.execution.platform, run.projectPath, parsed.data.script);
  const label = (run.deviceName ?? 'device') + ' · ' + run.projectPath + ' · ' + shell;
  run.emit({
    type: 'tool.requested',
    toolId,
    name: 'cxdt_exec',
    input: label + '\n' + script,
    target: shell === 'pwsh' ? 'Windows' : 'Linux',
  });
  const finish = (
    status: 'completed' | 'failed' | 'cancelled' | 'denied',
    output: string,
    exitCode: number | null = null,
  ) => {
    run.emit({ type: 'tool.result', toolId, status, output, exitCode });
    return reply(status === 'completed', output || status);
  };
  const { allowed } = await run.approve(toolId, 'approval', { reason: label });
  if (!allowed || run.signal.aborted) return finish('denied', 'Device execution declined');
  if (!run.deviceReady?.()) return finish('failed', 'Device disconnected. No local fallback.');
  // No shell on the server. The fixed alias selects the device's stdin script runner.
  const child = spawn(program('ssh'), ['-F', run.ssh.configPath, 'device-' + shell], {
    signal: run.signal,
  });
  let output = '',
    error = '';
  const append = (chunk: string) => {
    if (output.length < 128000) output = (output + chunk).slice(0, 128000);
  };
  child.stdout.setEncoding('utf8').on('data', append);
  child.stderr.setEncoding('utf8').on('data', append);
  child.on('error', (e) => (error = e.message));
  child.stdin.on('error', (e) => (error = e.message));
  child.stdin.end(script);
  const code = await new Promise<number | null>((resolve) => child.once('close', resolve));
  if (output.length === 128000) output += '\n[truncated]';
  return finish(
    run.signal.aborted ? 'cancelled' : code === 0 && !error ? 'completed' : 'failed',
    output + error,
    code,
  );
}
