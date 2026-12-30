import { useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';

type Ev = { title: string; detail?: string; city?: string; state?: string; at: string; note?: string; manual?: boolean };
type DeliveryEstimate = {
  kind: 'estimated' | 'confirmed';
  start: string;
  end: string;
};

type TrackingData = {
  tracking_code: string;
  status: string;
  customer_name?: string | null;
  destination_city?: string | null;
  destination_state?: string | null;
  local_delivery?: boolean;
  delivery_estimate?: DeliveryEstimate | null;
  delivery_estimate_pending?: boolean;
  events: Ev[];
  /** Pedido enviado em mais de um pacote: cada pacote com os produtos e as próprias movimentações. */
  packages?: PublicPackage[] | null;
  remaining_items?: PackageItem[] | null;
  remaining_label?: string | null;
};
type PackageItem = { name: string; detail: string; qty: number };
type PublicPackage = { number: number; label: string; status: string; shipped_at: string; delivered_at: string | null; items: PackageItem[]; events: { title: string; detail?: string; at: string }[] };

const fmtDate = (dateOnly: string) => new Date(`${dateOnly}T12:00:00`).toLocaleDateString('pt-BR', {
  day: '2-digit', month: '2-digit', year: 'numeric',
});

const fmt = (iso: string) => {
  const d = new Date(iso);
  return d.toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export default function PublicTracking() {
  const { codigo: rawCodigo } = useParams<{ codigo: string }>();
  // Link colado no fim de uma frase chega com ponto/vírgula grudado no código.
  const codigo = (rawCodigo ?? '').toUpperCase().replace(/[^A-Z0-9-]+/g, '');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<TrackingData | null>(null);

  const firstName = data?.customer_name?.trim().split(/\s+/)[0] || null;
  const destination = [data?.destination_city, data?.destination_state].filter(Boolean).join('/');

  useEffect(() => {
    document.title = `Rastreamento ${codigo ?? ''} | Banana Calçados`;
  }, [codigo]);

  useEffect(() => {
    let alive = true;
    let running = false;
    const loadTracking = async (initial = false) => {
      if (running) return;
      running = true;
      if (initial) {
        setLoading(true);
        setError(null);
      }
      try {
        const base = `https://${import.meta.env.VITE_SUPABASE_PROJECT_ID}.supabase.co/functions/v1/shipment-tracking-public`;
        const res = await fetch(
          `${base}?code=${encodeURIComponent(codigo ?? '')}&refresh=${Date.now()}`,
          { cache: 'no-store' },
        );
        const json = await res.json();
        if (!alive) return;
        if (!res.ok) {
          setError(json?.error === 'not_found' ? 'Objeto não encontrado.' : 'Não foi possível consultar o objeto.');
        } else {
          setData(json);
          setError(null);
        }
      } catch {
        if (alive && initial) setError('Não foi possível consultar o objeto.');
      } finally {
        running = false;
        if (alive && initial) setLoading(false);
      }
    };
    void loadTracking(true);
    const refresh = window.setInterval(() => {
      if (!document.hidden) void loadTracking(false);
    }, 60_000);
    const refreshWhenVisible = () => {
      if (!document.hidden) void loadTracking(false);
    };
    document.addEventListener('visibilitychange', refreshWhenVisible);
    return () => {
      alive = false;
      window.clearInterval(refresh);
      document.removeEventListener('visibilitychange', refreshWhenVisible);
    };
  }, [codigo]);

  return (
    <div className="min-h-screen bg-muted/40">
      <header className="bg-primary text-primary-foreground">
        <div className="max-w-2xl mx-auto px-4 py-5">
          <h1 className="text-lg font-semibold tracking-wide">Rastreamento de Objeto</h1>
          <p className="text-xs opacity-80">Acompanhe a movimentação da sua encomenda</p>
        </div>
      </header>

      <main className="max-w-2xl mx-auto px-4 py-6">
        <section className="bg-card border rounded-lg p-4 mb-5">
          <p className="text-xs text-muted-foreground">Código do objeto</p>
          <p className="text-xl font-mono font-bold tracking-wider">{codigo}</p>
          {data && (
            <div className="mt-3 space-y-3 border-t pt-3">
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {firstName && (
                  <div>
                    <p className="text-xs text-muted-foreground">Destinatário</p>
                    <p className="text-sm font-semibold">{firstName}</p>
                  </div>
                )}
                {destination && (
                  <div>
                    <p className="text-xs text-muted-foreground">Destino final</p>
                    <p className="text-sm font-semibold">{destination}</p>
                  </div>
                )}
              </div>
              <p className="inline-flex items-center rounded-full bg-primary/10 text-primary px-3 py-1 text-xs font-medium">
                {data.status}
              </p>
            </div>
          )}
        </section>

        {data?.delivery_estimate_pending && !data.delivery_estimate && !data.local_delivery && (
          <section className="bg-primary/5 border border-primary/20 rounded-lg p-4 mb-5" aria-label="Previsão de entrega">
            <p className="text-xs font-medium text-muted-foreground">Previsão de entrega</p>
            <p className="text-base font-semibold text-foreground mt-1">Calculando uma estimativa para o seu CEP...</p>
            <p className="text-xs text-muted-foreground mt-1">Ela aparecerá aqui em instantes.</p>
          </section>
        )}

        {data?.delivery_estimate && !data.local_delivery && (
          <section className="bg-primary/5 border border-primary/20 rounded-lg p-4 mb-5" aria-label="Previsão de entrega">
            <p className="text-xs font-medium text-muted-foreground">Previsão de entrega</p>
            {data.delivery_estimate.start === data.delivery_estimate.end ? (
              <p className="text-lg font-bold text-foreground mt-1">
                Até {fmtDate(data.delivery_estimate.end)}
              </p>
            ) : (
              <p className="text-lg font-bold text-foreground mt-1">
                Entre {fmtDate(data.delivery_estimate.start)} e {fmtDate(data.delivery_estimate.end)}
              </p>
            )}
            <p className="text-xs text-muted-foreground mt-1">
              {data.delivery_estimate.kind === 'confirmed'
                ? 'Prazo atualizado com as informações do envio.'
                : 'Estimativa calculada para o seu CEP. A previsão será atualizada quando o pedido for enviado.'}
            </p>
          </section>
        )}

        {loading && <p className="text-sm text-muted-foreground">Consultando...</p>}
        {error && !loading && (
          <div className="bg-card border rounded-lg p-6 text-center">
            <p className="text-sm text-muted-foreground">{error}</p>
          </div>
        )}

        {data && !loading && data.local_delivery && (
          <div className="bg-card border rounded-lg p-6 text-center">
            <p className="text-base font-semibold text-primary">Entrega em Valadares, MG</p>
          </div>
        )}

        {data && !loading && !data.local_delivery && !!data.packages?.length && (
          <section aria-label="Pacotes do pedido" className="mb-6 space-y-3">
            <div className="rounded-lg border border-primary/40 bg-primary/5 p-4">
              <p className="text-base font-semibold text-foreground">Seu pedido está indo em mais de um pacote</p>
              <p className="text-sm text-muted-foreground">Cada pacote tem o seu próprio andamento. Veja abaixo o que vai em cada um.</p>
            </div>
            {data.packages.map((pkg) => (
              <article key={pkg.number} className="bg-card border rounded-lg p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h2 className="text-base font-bold text-foreground">{pkg.label}</h2>
                  <span className={`rounded-full px-3 py-1 text-xs font-semibold ${pkg.delivered_at ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground'}`}>{pkg.status}</span>
                </div>
                <ul className="mt-2 space-y-1">
                  {pkg.items.map((item, i) => (
                    <li key={i} className="break-words text-sm text-foreground">{item.qty}x {item.name}{item.detail ? ` · ${item.detail}` : ''}</li>
                  ))}
                </ul>
                <ol className="mt-3 space-y-2 border-t pt-3">
                  {pkg.events.map((e, i) => (
                    <li key={i} className="flex gap-3">
                      <span className={`mt-1.5 h-2.5 w-2.5 shrink-0 rounded-full ${i === 0 ? 'bg-primary' : 'bg-muted-foreground/40'}`} />
                      <div className="min-w-0">
                        <p className={`text-sm font-semibold ${i === 0 ? 'text-primary' : 'text-foreground'}`}>{e.title}</p>
                        {e.detail && <p className="text-sm text-muted-foreground">{e.detail}</p>}
                        <p className="text-xs text-muted-foreground">{fmt(e.at)}</p>
                      </div>
                    </li>
                  ))}
                </ol>
              </article>
            ))}
            {!!data.remaining_items?.length && (
              <article className="rounded-lg border-2 border-dashed border-border bg-card p-4">
                <h2 className="text-base font-bold text-foreground">{data.remaining_label || 'Próximo pacote — aguardando produto'}</h2>
                <ul className="mt-2 space-y-1">
                  {data.remaining_items.map((item, i) => (
                    <li key={i} className="break-words text-sm text-foreground">{item.qty}x {item.name}{item.detail ? ` · ${item.detail}` : ''}</li>
                  ))}
                </ul>
                <p className="mt-2 text-sm text-muted-foreground">Assim que este pacote sair, o andamento dele aparece aqui.</p>
              </article>
            )}
            <h2 className="pt-2 text-sm font-semibold text-muted-foreground">Histórico do pedido</h2>
          </section>
        )}

        {data && !loading && !data.local_delivery && (
          <ol className="bg-card border rounded-lg divide-y">
            {data.events.map((e, i) => (
              <li key={i} className="p-4 flex gap-4">
                <div className="flex flex-col items-center pt-1">
                  <span className={`h-3 w-3 rounded-full ${i === 0 ? 'bg-primary' : 'bg-muted-foreground/40'}`} />
                  {i < data.events.length - 1 && <span className="w-px flex-1 bg-border mt-1" />}
                </div>
                <div className="min-w-0">
                  <p className={`text-sm font-semibold ${i === 0 ? 'text-primary' : 'text-foreground'}`}>{e.title}</p>
                  {e.detail && <p className="text-sm text-muted-foreground">{e.detail}</p>}
                  {e.note && <p className="mt-1 whitespace-pre-wrap break-words text-sm text-foreground">{e.note}</p>}
                  <p className="text-xs text-muted-foreground mt-1">
                    {[e.city ? (e.state ? `${e.city}/${e.state}` : e.city) : '', fmt(e.at)].filter(Boolean).join(' — ')}
                  </p>
                  {e.manual && (
                    <span className="mt-1 inline-block rounded bg-muted px-1.5 py-0.5 text-[11px] font-medium text-muted-foreground">Atualizado pela loja</span>
                  )}
                </div>
              </li>
            ))}
          </ol>
        )}

        {!data?.local_delivery && (
          <p className="text-[11px] text-muted-foreground text-center mt-6">
            As informações são atualizadas conforme a movimentação do objeto.
          </p>
        )}
      </main>
    </div>
  );
}
