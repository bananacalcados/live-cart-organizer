import { describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import ts from 'typescript';

const compiled = ts.transpileModule(readFileSync('supabase/functions/selfservice-message-worker/index.ts', 'utf8').replace(/^import .*;\s*$/gm, ''), { compilerOptions: { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.None } }).outputText;

describe('worker do cadastro vitalício sem provedor', () => {
  it('executa a etapa interna e não chama envio de WhatsApp', async () => {
    const row: any = { id: 'job-1', kind: 'lifetime_auto_cart', order_id: '44444444-4444-4444-8444-000000000001', whatsapp_number_id: null, claimed_at: 'claim-1', attempts: 0, payload: { access_id: '22222222-2222-4222-8222-222222222222', order_id: '44444444-4444-4444-8444-000000000001' } };
    let claims = 0;
    const rpc = vi.fn(async (name: string) => {
      if (name === 'selfservice_queue_claim') return { data: claims++ === 0 ? [row] : [], error: null };
      if (name === 'selfservice_instance_gate') return { data: true, error: null };
      throw new Error(`RPC inesperada: ${name}`);
    });
    const query = {
      update(payload: Record<string, unknown>) { Object.assign(row, payload); return this; },
      select() { return this; }, eq() { return this; }, lte() { return this; },
      then(resolve: (value: unknown) => unknown) { return Promise.resolve({ data: [], error: null, count: 0 }).then(resolve); },
    };
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (!url.endsWith('/live-selfservice')) throw new Error('Envio real proibido no teste');
      const body = JSON.parse(String(init?.body || '{}'));
      expect(body).toEqual({ action: 'lifetime_auto_cart', access_id: row.payload.access_id, orderId: row.order_id });
      return new Response(JSON.stringify({ ok: true, sent: true }), { status: 200 });
    });
    let handler: ((req: Request) => Promise<Response>) | undefined;
    runInNewContext(compiled, {
      Deno: { env: { get: () => 'test-only' }, serve: (h: any) => { handler = h; } },
      withAccessLog: (_: string, h: any) => h,
      createClient: () => ({ rpc, from: () => Object.create(query) }),
      isAuthorizedCron: async () => true,
      fetch: fetchMock, Request, Response, Headers, URL, AbortSignal: { timeout: () => undefined }, console, setTimeout,
    });
    if (!handler) throw new Error('Handler não carregado');
    const response = await handler(new Request('http://localhost/worker', { method: 'POST', headers: { Authorization: 'Bearer test-only' }, body: '{}' }));
    expect(response.status).toBe(200);
    expect(row.last_error).toBeNull();
    expect(await response.json()).toEqual({ ok: true, processed: 1, remaining: 0 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('sent');
    expect(row.payload.message_id).toBe('internal:job-1');
  });
});
