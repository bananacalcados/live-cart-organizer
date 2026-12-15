#!/usr/bin/env python3
"""Gera OFERTA-POR-TAMANHO-FINAL.md e SEM-FOTO-FINAL.md a partir de UMA leitura
(sql/oferta_tamanho_LEITURA_FINAL.sql). Só lê o arquivo de resultado e escreve os dois
relatórios; não fala com o sistema. Uso: python3 gerar_relatorio_final.py <arquivo_resultado>"""
import json, re, sys, os
from collections import defaultdict
from datetime import datetime, timedelta, timezone

AQUI = os.path.dirname(os.path.abspath(__file__))
# Números do relatório de 15/12 (leitura das 17:04), para a comparação.
ANTES = {'lote_parado': (965, 1712, 300211.89, 207344.83), 'excesso': (28, 51, 9694.49, 8724.99),
         'sem_foto': (459, 178), 'estimada': 512, 'sem_custo': 87}

def carregar(caminho):
    t = open(caminho, encoding='utf-8').read()
    d = json.loads(t[t.index('{'):t.rindex('}') + 1])
    cols = d['colunas'].split(',')
    return [dict(zip(cols, l)) for l in (d['linhas'] or [])], d

def n(v): return float(v) if v is not None else 0.0
def i(v): return int(round(n(v)))
def rs(v): return 'R$ ' + f'{n(v):,.2f}'.replace(',', 'X').replace('.', ',').replace('X', '.')
def pct(v): return f'{i(v)}%'
def nome(r): return re.sub(r'(\s*[-–]\s*\d{0,2})+$', '', (r['produto'] or '').strip()).strip()
def tabela(cab, linhas):
    out = ['| ' + ' | '.join(cab) + ' |', '| ' + ' | '.join('---' for _ in cab) + ' |']
    out += ['| ' + ' | '.join(str(c).replace('|', '/') for c in l) + ' |' for l in linhas]
    return '\n'.join(out)
def soma(rows):
    return (len(rows), sum(i(r['pares_em_oferta']) for r in rows),
            sum(i(r['pares_em_oferta']) * n(r['preco_cheio']) for r in rows),
            sum(i(r['pares_em_oferta']) * n(r['preco_com_desconto']) for r in rows))
def linha_soma(rows): return [x if k < 2 else rs(x) for k, x in enumerate(soma(rows))]

def main(caminho):
    rows, d = carregar(caminho)
    lido = datetime.fromisoformat(d['lido_em'].replace('Z', '+00:00')).astimezone(timezone(timedelta(hours=-3)))
    quando = lido.strftime('%d/%m/%Y às %H:%M')
    L = [r for r in rows if r['regra_aplicada'] == 'lote_parado']
    E = [r for r in rows if r['regra_aplicada'] == 'excesso']
    tl, te = soma(L), soma(E)
    novos = [r for r in L if r['lote_origem'] == 'novo_apos_esgotar']
    semfoto = [r for r in L + E if not r['tem_foto']]
    excl = defaultdict(list)
    for r in rows:
        if r['motivo_exclusao']: excl[r['motivo_exclusao']].append(r)
    sf = (len(semfoto), len({(r['parent_sku'], (r['cor'] or '').strip().lower()) for r in semfoto}))
    est = sum(1 for r in L if r['data_estimada'])
    A = ANTES
    o = ['# Oferta por tamanho — leitura FINAL\n',
         f'Leitura única de {quando} (Brasília), {len(rows)} variações com saldo, {d.get("segundos", "?")} s. '
         '**Somente conferência: nenhum preço, estoque, oferta, venda ou disparo foi alterado.**\n',
         '## Totais por regra\n',
         tabela(['Regra', 'Variações', 'Pares em oferta', 'Preço cheio', 'Com desconto'], [
             ['Lote parado', tl[0], tl[1], rs(tl[2]), rs(tl[3])],
             ['Excesso (10%)', te[0], te[1], rs(te[2]), rs(te[3])],
             ['**Total**', tl[0] + te[0], tl[1] + te[1], rs(tl[2] + te[2]), rs(tl[3] + te[3])]]),
         f'\nDentro do lote parado, **{len(novos)} variações / {sum(i(r["pares_em_oferta"]) for r in novos)} pares** '
         'são LOTE NOVO (lote antigo todo vendido, saldo continuou e ficou 30 dias sem vender).\n',
         '## O que mudou em relação ao relatório de 15/12 (17:04)\n',
         tabela(['Item', '15/12', 'Agora', 'Diferença'], [
             ['Lote parado — variações / pares', f'{A["lote_parado"][0]} / {A["lote_parado"][1]}', f'{tl[0]} / {tl[1]}', f'{tl[0]-A["lote_parado"][0]:+d} / {tl[1]-A["lote_parado"][1]:+d}'],
             ['Lote parado — preço cheio', rs(A['lote_parado'][2]), rs(tl[2]), rs(tl[2] - A['lote_parado'][2])],
             ['Excesso — variações / pares', f'{A["excesso"][0]} / {A["excesso"][1]}', f'{te[0]} / {te[1]}', f'{te[0]-A["excesso"][0]:+d} / {te[1]-A["excesso"][1]:+d}'],
             ['Excesso — preço cheio', rs(A['excesso'][2]), rs(te[2]), rs(te[2] - A['excesso'][2])],
             ['Sem foto — variações / produtos+cor', f'{A["sem_foto"][0]} / {A["sem_foto"][1]}', f'{sf[0]} / {sf[1]}', f'{sf[0]-A["sem_foto"][0]:+d} / {sf[1]-A["sem_foto"][1]:+d}'],
             ['Com data estimada', A['estimada'], est, f'{est-A["estimada"]:+d}'],
             ['Sem custo (fora)', A['sem_custo'], len(excl['sem_custo']), f'{len(excl["sem_custo"])-A["sem_custo"]:+d}']]),
         '\nMotivos da diferença: (1) balanço/contagem deixou de contar como par recém-chegado no excesso; '
         '(2) lote antigo esgotado que parou de novo passou a formar lote novo; '
         '(3) entrou a correção da devolução/cancelamento que volta para tamanho zerado depois de 30 dias; '
         '(4) troca feita no PDV passou a ser tratada como par antigo voltando; (5) vendas e entradas desde então.\n',
         '## Regras calculadas\n',
         '- **Lote parado:** 30 dias com saldo e sem vender criam o lote. Em oferta = menor entre (lote − vendas depois do lote) e o saldo. Faixas por tempo parado: mais de 30/60/90/180 dias = 10/15/25/50%, nunca abaixo do custo. Zero → positivo por entrada, balanço ou ajuste reinicia o relógio; devolução, troca e cancelamento não.\n'
         '- **Lote novo:** só depois de o lote antigo ser todo vendido; quantidade = saldo no dia em que completou 30 dias sem venda; relógio a partir da última venda. Quem ainda está vendendo não forma lote.\n'
         '- **Excesso:** saldo antigo − (venda média diária dos últimos 90 dias × 60), arredondado para baixo, 10% fixo. Saldo antigo = saldo − chegada real dos últimos 30 dias. Balanço não conta como chegada; ajuste sem classificação e estorno contam.\n'
         '- Lote parado prevalece sobre o excesso; nunca somam. Sem tamanho e tamanho que não é numeração (P/M/G, textos) ficam fora. Sem custo fica fora.\n',
         '## Lote parado — por faixa\n',
         tabela(['Faixa', 'Variações', 'Pares', 'Preço cheio', 'Com desconto'],
                [[pct(f)] + linha_soma([r for r in L if i(r['desconto_pct']) == f]) for f in (10, 15, 25, 50)])]
    for titulo, base in (('Lote parado', L), ('Excesso', E)):
        g = defaultdict(list)
        for r in base: g[r['genero']].append(r)
        o += [f'\n## Por gênero — {titulo}\n',
              tabela(['Gênero', 'Variações', 'Pares', 'Preço cheio', 'Com desconto', 'Sem foto'],
                     [[k] + linha_soma(v) + [sum(1 for r in v if not r['tem_foto'])]
                      for k, v in sorted(g.items(), key=lambda kv: -soma(kv[1])[1])])]
    rot = {'sem_custo': 'Sem custo', 'sem_preco': 'Sem preço', 'piso_custo': 'Piso de custo sem desconto nenhum', 'sem_tamanho': 'Sem tamanho',
           'tamanho_fora_numeracao': 'Tamanho que não é numeração (P/M/G, textos) — fora de vez',
           'recem_chegado': 'Recém-chegado (teria excesso se os pares fossem antigos)',
           'dentro_da_cobertura': 'Gira e está dentro de 60 dias de cobertura',
           'sem_lote_30_dias': 'Ainda sem 30 dias parado e sem venda em 90 dias',
           'lote_zerado': 'Lote já vendido, sem venda em 90 dias e ainda sem 30 dias parado de novo'}
    o += ['\n## O que ficou fora, e por quê\n',
          tabela(['Motivo', 'Variações', 'Pares em estoque', 'Teriam oferta'],
                 [[rot.get(k, k), len(v), sum(i(r['saldo_atual']) for r in v), sum(1 for r in v if r['regra_candidata'])]
                  for k, v in sorted(excl.items(), key=lambda kv: -len(kv[1])) if v]),
          f'\nCom oferta e sem foto: **{sf[0]} variações** em **{sf[1]} produtos+cor** (lista em `SEM-FOTO-FINAL.md`). '
          f'Com data estimada: **{est} variações** do lote parado.\n',
          '## Caso citado: 9060 bege 34 e 35\n']
    caso = [r for r in rows if '9060' in (r['produto'] or '') and 'bege' in (r['cor'] or '').lower() and str(r['tamanho']).strip() in ('34', '35')]
    res = lambda r: (f'**{r["regra_aplicada"].replace("_", " ")}: {i(r["pares_em_oferta"])} par(es) a {pct(r["desconto_pct"])}**'
                     if r['regra_aplicada'] != 'nenhuma' else f'sem oferta ({r["motivo_exclusao"]})')
    v3 = lambda r: f'{i(r["vendas_30d"])}/{i(r["vendas_60d"])}/{i(r["vendas_90d"])}'
    cob = lambda r: (f'{i(r["cobertura_dias"])}d' + ('*' if r['periodo_giro_parcial'] else '')) if r['cobertura_dias'] is not None else 'sem giro'
    sn = lambda b: 'sim' if b else 'não'
    o.append(tabela(['Tamanho', 'Loja', 'Saldo', 'Vendas 30/60/90', 'Cobertura', 'Chegada 30d', 'Balanço 30d', 'Saldo antigo', 'Excesso', 'Lote', 'Resultado'],
                    [[r['tamanho'], r['loja'], i(r['saldo_atual']), v3(r), cob(r), i(r['entradas_reposicao_30d']), i(r['entradas_balanco_30d']),
                      i(r['saldo_antigo']), i(r['pares_excesso']), i(r['pares_restantes_lote']), res(r)]
                     for r in sorted(caso, key=lambda r: (str(r['tamanho']), r['loja']))]) if caso else 'Nenhuma variação 9060 bege 34/35 com saldo nesta leitura.')
    chave = lambda r: (-i(r['pares_em_oferta']), -i(r['pares_em_oferta']) * n(r['preco_cheio']))
    o += ['\n## 30 maiores casos — lote parado\n',
          tabela(['#', 'Produto', 'Cor / tam.', 'Loja', 'Saldo', 'Parado há', 'Lote → em oferta', 'Desconto', 'Preço → com desconto', 'Custo', 'Lote novo', 'Data estimada', 'Foto'],
                 [[k, nome(r), f'{r["cor"]} / {r["tamanho"]}', r['loja'], i(r['saldo_atual']), f'{r["dias_parado"]}d', f'{i(r["pares_lote"])} → **{i(r["pares_em_oferta"])}**',
                   pct(r['desconto_pct']), f'{rs(r["preco_cheio"])} → **{rs(r["preco_com_desconto"])}**', rs(r['custo']),
                   sn(r['lote_origem'] == 'novo_apos_esgotar'), sn(r['data_estimada']), sn(r['tem_foto'])]
                  for k, r in enumerate(sorted(L, key=chave)[:30], 1)]),
          '\n## 30 maiores casos — excesso\n',
          tabela(['#', 'Produto', 'Cor / tam.', 'Loja', 'Saldo', 'Saldo antigo', 'Vendas 30/60/90', 'Cobertura', 'Em oferta', 'Preço → com desconto', 'Custo', 'Foto'],
                 [[k, nome(r), f'{r["cor"]} / {r["tamanho"]}', r['loja'], i(r['saldo_atual']), i(r['saldo_antigo']), v3(r), cob(r), f'**{i(r["pares_em_oferta"])}**',
                   f'{rs(r["preco_cheio"])} → **{rs(r["preco_com_desconto"])}**', rs(r['custo']), sn(r['tem_foto'])]
                  for k, r in enumerate(sorted(E, key=chave)[:30], 1)]),
          '\n\\* média calculada pelo período de existência (menos de 90 dias).\n']
    if novos:
        o += ['## Lotes novos (lote antigo esgotado e parado de novo)\n',
              tabela(['Produto', 'Cor / tam.', 'Loja', 'Saldo', 'Última venda', 'Parado há', 'Em oferta', 'Desconto'],
                     [[nome(r), f'{r["cor"]} / {r["tamanho"]}', r['loja'], i(r['saldo_atual']), (r['inicio_periodo_parado'] or '')[:10], f'{r["dias_parado"]}d',
                       i(r['pares_em_oferta']), pct(r['desconto_pct'])] for r in sorted(novos, key=chave)]), '']
    for k, t in (('sem_tamanho', 'Fora: sem tamanho preenchido'), ('tamanho_fora_numeracao', 'Fora de vez: tamanho que não é numeração de calçado')):
        o += [f'## {t}\n',
              tabela(['Produto', 'Cor', 'Tamanho', 'Loja', 'Saldo'], [[nome(r), r['cor'], r['tamanho'] or '(vazio)', r['loja'], i(r['saldo_atual'])]
                     for r in sorted(excl[k], key=lambda r: -i(r['saldo_atual']))]) if excl[k] else 'Nenhuma.', '']
    o += ['## Entradas dos últimos 30 dias — como cada tipo foi classificado\n',
          '"Conta" = é par recém-chegado e sai do saldo antigo do excesso. Conferir se algum motivo está no grupo errado.\n',
          tabela(['Grupo', 'Tipo gravado', 'Motivo', 'Lançamentos', 'Pares'],
                 [[m[0][2:], m[1], m[2], m[3], i(m[4])] for m in (d.get('movimentos') or [])]),
          '\n## Provas e limites\n',
          '- 57 conferências com lojas e produtos fictícios, todas desfeitas (`sql/oferta_tamanho_PROVA.sql`).\n'
          '- A leitura completa é pesada: rodar uma vez, fora de live e de disparo. Não serve para tela.\n'
          '- Vendas registradas desde fev/2026; entradas e balanços desde jun/2026. Cadastro criado já com saldo fica com data estimada.\n']
    open(os.path.join(AQUI, 'OFERTA-POR-TAMANHO-FINAL.md'), 'w', encoding='utf-8').write('\n'.join(o))

    g = defaultdict(list)
    for r in semfoto: g[(r['parent_sku'], (r['cor'] or '').strip().lower())].append(r)
    def tam(v):
        return ', '.join(sorted({str(r['tamanho']).strip() for r in v}, key=lambda s: (re.sub(r'\D.*', '', s).zfill(3), s)))
    grupos = sorted(g.values(), key=lambda v: (-sum(i(r['pares_em_oferta']) for r in v), nome(v[0])))
    s = [f'# Com oferta e SEM FOTO — para fotografar (leitura final de {quando})\n',
         'Variações que entram na oferta por tamanho (lote parado ou excesso) e não têm foto cadastrada para a cor. Agrupado por produto + cor, do maior número de pares para o menor.\n',
         f'**{len(grupos)} produtos+cor**, {len(semfoto)} variações, {sum(i(r["pares_em_oferta"]) for r in semfoto)} pares em oferta '
         f'({rs(sum(i(r["pares_em_oferta"]) * n(r["preco_cheio"]) for r in semfoto))} a preço cheio). Uma foto por produto+cor resolve todos os tamanhos da linha.\n',
         tabela(['#', 'Produto', 'Cor', 'Loja(s)', 'Tamanhos em oferta', 'Variações', 'Pares em oferta', 'Regra', 'Maior desconto', 'Preço cheio'],
                [[k, nome(v[0]), v[0]['cor'], ' + '.join(sorted({r['loja'].replace('Loja ', '') for r in v})), tam(v), len(v), sum(i(r['pares_em_oferta']) for r in v),
                  ' + '.join(sorted({r['regra_aplicada'].replace('_', ' ') for r in v})), pct(max(n(r['desconto_pct']) for r in v)), rs(max(n(r['preco_cheio']) for r in v))]
                 for k, v in enumerate(grupos, 1)])]
    open(os.path.join(AQUI, 'SEM-FOTO-FINAL.md'), 'w', encoding='utf-8').write('\n'.join(s) + '\n')
    antigo = os.path.join(AQUI, 'SEM-FOTO-2026-12-15.md')
    if os.path.exists(antigo):
        t = open(antigo, encoding='utf-8').read()
        if 'Substituído' not in t:
            open(antigo, 'w', encoding='utf-8').write('> **Substituído por `SEM-FOTO-FINAL.md`** (leitura final). Esta lista fica só como histórico.\n\n' + t)
    print(f'OK: {len(rows)} variações; lote parado {tl[0]}/{tl[1]} pares; excesso {te[0]}/{te[1]} pares; lotes novos {len(novos)}; sem foto {sf[0]} em {sf[1]} produtos+cor')

if __name__ == '__main__':
    if len(sys.argv) != 2: sys.exit(__doc__)
    main(sys.argv[1])
