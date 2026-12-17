import json,subprocess,sys,os
env=dict(os.environ,PGHOST='/tmp/rlspg',PGPORT='5432',PGUSER='nobody',PGDATABASE='postgres'); env.pop('PGPASSWORD',None)
def ps(sql):
    r=subprocess.run(['psql','-X','-At','-F','\t','-q','-f','-'],input=sql,capture_output=True,text=True,env=env)
    return r.stdout,r.stderr
S=json.load(open('sets.json')); TB={(t['s'],t['t']):t for t in json.load(open('tables.json'))}
CH=json.load(open('changes.json'))
PROF={'anon':None,'logado_sem_papel':'11111111-2222-4333-8444-555555555555','admin':'25b64853-76e9-4b87-9358-03bc051d594f',
 'modulos_9_com_estornos':'3885c650-06f6-48bd-9996-cc7a398b5749','modulos_sem_chat':'d23740cd-f682-4ac9-95f2-4c622927b690','so_chat':'ce782f81-2039-4ba1-b655-925b83ad3aaf','equipe_5_modulos':'b0fe3406-ec12-48da-8478-038f19e460b5'}
def claims(uid): return '{"role":"anon"}' if uid is None else '{"sub":"%s","role":"authenticated","email":"x@x.com"}'%uid
mode=sys.argv[1]
if mode=='setup':
    sql="""create or replace function t.run(q text) returns text language plpgsql as $$ declare r text; begin execute q into r; raise exception using message='OK:'||coalesce(r,'null'), errcode='P9999'; exception when others then return sqlerrm; end $$;
create or replace function t.ins(src text, dst text) returns text language plpgsql as $$ declare c record; ok int:=0; bad int:=0; h text:=''; begin
 for c in execute format('select ctid from %s limit 40', src) loop begin execute format('insert into %s select * from %s where ctid=$1', dst, src) using c.ctid; ok:=ok+1; h:=md5(h||c.ctid::text); exception when others then bad:=bad+1; end; end loop;
 raise exception using message='OK:'||ok||'/'||bad||':'||h, errcode='P9999'; exception when sqlstate 'P9999' then return sqlerrm; end $$;
grant execute on all functions in schema t to anon, authenticated; drop table if exists t.tests; create table t.tests(tbl text, op text, q text);\n"""
    for s,t in S['A']:
        fq='%s."%s"'%(s,t); c0=TB[(s,t)]['cols'][0][0]; cp='t."c_%s_%s"'%(s,t)
        agg="select count(*)||':'||coalesce(md5(string_agg(h,',' order by h)),'') from"
        sql+='drop table if exists %s; create table %s as select * from %s; grant select on %s to anon, authenticated;\n'%(cp,cp,fq,cp)
        for op,q in (('select',"%s (select md5(x::text) h from %s x) q"%(agg,fq)),
                     ('delete',"with d as (delete from %s x returning md5(x::text) h) %s d"%(fq,agg)),
                     ('update','with d as (update %s x set "%s"="%s" returning md5(x::text) h) %s d'%(fq,c0,c0,agg))):
            sql+="insert into t.tests values ($a$%s$a$,'%s',$a$%s$a$);\n"%(fq,op,q)
        sql+="insert into t.tests values ($a$%s$a$,'insert',$a$INS %s|%s$a$);\n"%(fq,cp,fq)
    sql+="grant select on t.tests to anon, authenticated;"
    o,e=ps(sql); print(e[:1500])
elif mode=='e2e':
    res={}
    for name,uid in PROF.items():
        role='anon' if uid is None else 'authenticated'
        sql="select set_config('request.jwt.claims','%s',false);\nset role %s;\nselect tbl, op, case when op='insert' then t.ins(split_part(substr(q,5),'|',1), split_part(substr(q,5),'|',2)) else t.run(q) end from t.tests order by 1,2;"%(claims(uid),role)
        o,e=ps(sql)
        if e.strip(): print('STDERR',name,e[:500])
        res[name]={tuple(l.split('\t')[:2]):l.split('\t',2)[2] for l in o.splitlines() if l.count('\t')>=2}
    json.dump({p:{'|'.join(k):v for k,v in d.items()} for p,d in res.items()},open(sys.argv[2],'w'))
    import collections
    for p,d in res.items():
        c=collections.Counter('ok' if v.startswith('OK:') else 'err' for v in d.values()); nz=sum(1 for k,v in d.items() if v.startswith('OK:') and not v.startswith('OK:0'))
        print(p,dict(c),'nonzero',nz)
elif mode=='expr':
    out={}; tot=0; diff=0; errs={}
    for name,uid in PROF.items():
        sql="select set_config('request.jwt.claims','%s',false);\n"%claims(uid)
        for i,c in enumerate(CH):
            fq='%s."%s"'%(c['schemaname'],c['tablename'])
            for k,nv in c['new'].items():
                q="select count(*) filter (where (%s) is distinct from (%s))||'/'||count(*) from %s"%(c[k],nv,fq)
                sql+="select %d, '%s', t.run($qq$%s$qq$);\n"%(i,k,q)
        o,e=ps(sql)
        if e.strip(): print('STDERR',name,e[:300])
        for l in o.splitlines():
            a=l.split('\t',2)
            if len(a)<3: continue
            tot+=1
            if a[2].startswith('OK:'):
                d,n=a[2][3:].split('/')
                if d!='0': diff+=1; out.setdefault(name,[]).append((CH[int(a[0])]['tablename'],CH[int(a[0])]['policyname'],a[1],a[2]))
            else: errs.setdefault(a[2][:120],[]).append((name,CH[int(a[0])]['tablename'],CH[int(a[0])]['policyname']))
    print('expr checks',tot,'divergent',diff,'error kinds',len(errs))
    for k,v in errs.items(): print(len(v),k,v[:3])
    print(json.dumps(out)[:2000])
elif mode=='cmp':
    a=json.load(open(sys.argv[2])); b=json.load(open(sys.argv[3])); n=0; bad=[]
    for p in a:
        for k in a[p]:
            n+=1
            if a[p][k]!=b[p].get(k): bad.append((p,k,a[p][k][:80],str(b[p].get(k))[:80]))
    print('compared',n,'different',len(bad)); print(bad[:20])
    import collections; print(collections.Counter(v[:60] for p in a for v in a[p].values() if not v.startswith('OK:')).most_common(8))
