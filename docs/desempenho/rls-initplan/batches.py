import json,os
al=json.load(open('alters.json')); TB={(t['s'],t['t']):t for t in json.load(open('tables.json'))}
tabs=sorted({(a['s'],a['t']) for a in al})
pub=[k for k in tabs if k[0]=='public']
first=[k for k in pub if k[1]=='pos_sales' or k[1].startswith('chat_')]
rest=[k for k in pub if k not in first]
groups=[first]+[rest[i:i+21] for i in range(0,len(rest),21)]+[[k for k in tabs if k[0]=='storage']]
USERS=['25b64853-76e9-4b87-9358-03bc051d594f','3885c650-06f6-48bd-9996-cc7a398b5749','11111111-2222-4333-8444-555555555555']
os.makedirs('mig',exist_ok=True)
for gi,g in enumerate(groups):
    fq=['%s."%s"'%k for k in g]
    cnt=[f for k,f in zip(g,fq) if TB[k]['n']<=20000 and k[0]=='public']
    arr=lambda l:'ARRAY[%s]::text[]'%','.join("'%s'"%x for x in l)
    fn="""DO $chk$
DECLARE t text; u text; n bigint; phase text := '%s';
BEGIN
  IF phase = 'before' THEN
    CREATE TEMP TABLE _rls_initplan_chk(tbl text, usr text, n bigint) ON COMMIT DROP;
  END IF;
  FOREACH t IN ARRAY %s LOOP
    FOREACH u IN ARRAY %s LOOP
      PERFORM set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
      EXECUTE 'SET LOCAL ROLE authenticated';
      EXECUTE 'SELECT count(*) FROM ' || t INTO n;
      EXECUTE 'RESET ROLE';
      IF phase = 'before' THEN INSERT INTO _rls_initplan_chk VALUES (t, u, n);
      ELSIF n IS DISTINCT FROM (SELECT c.n FROM _rls_initplan_chk c WHERE c.tbl = t AND c.usr = u) THEN
        RAISE EXCEPTION 'RLS initplan: leitura de %% mudou para o usuario %% (agora %%)', t, u, n;
      END IF;
    END LOOP;
  END LOOP;
  PERFORM set_config('request.jwt.claims', '', true);
END $chk$;"""
    sql=["-- Permissao avaliada uma vez por consulta: so envolve chamadas de permissao em (select ...). Mesma logica, roles, comando e nome.",
         "-- Dentro da mesma transacao: conta as linhas visiveis para 3 perfis antes e depois, e desfaz tudo se algo mudar.",
         "SET LOCAL lock_timeout = '800ms';", fn%('before',arr(cnt),arr(USERS))]
    sql+=[a['sql'] for a in al if (a['s'],a['t']) in g]
    sql.append(fn%('after',arr(cnt),arr(USERS)))
    open('mig/b%02d.sql'%gi,'w').write('\n'.join(sql)+'\n')
    print(gi,len(g),'tables',sum(1 for a in al if (a['s'],a['t']) in g),'policies; counted',len(cnt),[k[1] for k in g][:4])
