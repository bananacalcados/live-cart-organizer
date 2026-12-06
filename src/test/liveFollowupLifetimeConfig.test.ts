import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';
import { z } from 'zod';
import { DEFAULT_FOLLOWUP_CONFIG } from '../../supabase/functions/_shared/live-followup-rules';

const compiled = ts.transpileModule(readFileSync('supabase/functions/live-followup-admin/index.ts', 'utf8').replace(/^import .*;\s*$/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

async function save(seconds?: number) {
  const upsert = vi.fn((row: any) => Promise.resolve({ error: null, data: row }));
  let handler: ((req: Request) => Promise<Response>) | undefined;
  runInNewContext(compiled, {
    Deno: { env: { get: () => 'test-only' }, serve: (h: any) => { handler = h; } },
    withAccessLog: (_: string, h: any) => h,
    createClient: () => ({ from: () => ({ upsert }) }),
    requireAuth: async () => null,
    DEFAULT_FOLLOWUP_CONFIG,
    followupConfig: async () => DEFAULT_FOLLOWUP_CONFIG,
    scheduleGlobalFollowups: vi.fn(), resolveIgAccountByNumberId: vi.fn(),
    z, corsHeaders: {}, Request, Response, Headers, URL, URLSearchParams, AbortSignal: { timeout: () => undefined }, console, fetch: vi.fn(),
  });
  if (!handler) throw new Error('Handler não carregado');
  const config = { ...DEFAULT_FOLLOWUP_CONFIG, ...(seconds === undefined ? {} : { lifetime_auto_send_seconds: seconds }) };
  const response = await handler(new Request('http://localhost/admin', { method: 'POST', body: JSON.stringify({ action: 'save', config }) }));
  return { response, upsert };
}

describe('prazo global do cadastro vitalício', () => {
  it('recusa menos de 30 segundos', async () => {
    const { response, upsert } = await save(29);
    expect(response.status).toBe(400);
    expect(upsert).not.toHaveBeenCalled();
  });
  it('aceita 30 segundos', async () => {
    const { response } = await save(30);
    expect(response.status).toBe(200);
  });
  it('mantém 60 segundos quando o campo não existe nas configurações antigas', async () => {
    const { response, upsert } = await save();
    expect(response.status).toBe(200);
    expect(upsert.mock.calls[0][0].value.lifetime_auto_send_seconds).toBe(60);
  });
});
