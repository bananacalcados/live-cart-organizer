import json,re,subprocess,os,sys
P=json.load(open('policies.json')); CH=json.load(open('changes.json'))
TB=json.load(open('tables.json')); EN=json.load(open('enums.json')); FN=json.load(open('funcs.json')); VW=json.load(open('views.json')) or []
A={(c['schemaname'],c['tablename']) for c in CH}
tbl={(t['s'],t['t']):t for t in TB}
polA=[p for p in P if (p['schemaname'],p['tablename']) in A]
text=' '.join((p['qual'] or '')+' '+(p['with_check'] or '') for p in polA)
byname={}
for f in FN: byname.setdefault(f['proname'],[]).append(f)
clos=set(); todo=[n for n in byname if re.search(r'(?<![\w])'+re.escape(n)+r'\(',text)]
while todo:
    n=todo.pop()
    if n in clos: continue
    clos.add(n)
    for f in byname[n]:
        for m in set(re.findall(r'([a-z_][a-z0-9_]*)\(',f['prosrc'].lower())):
            if m in byname and m not in clos: todo.append(m)
ftext=' '.join(f['prosrc'] for n in clos for f in byname[n])
alltext=(text+' '+ftext).lower()
words=set(re.findall(r'[a-z_][a-z0-9_]*',alltext))
views=[v for v in VW if v['t'] in words]
vtext=' '.join(v['def'] for v in views).lower(); words|=set(re.findall(r'[a-z_][a-z0-9_]*',vtext))
B={k for k in tbl if k[1] in words}
enumnames={e['typname'] for e in EN}
def coltype(c):
    name,ty,tt,ns=c
    if ns=='pg_catalog': return ty
    if ns=='public' and tt=='e': return ty if '.' in ty else ty
    return 'text[]' if ty.endswith('[]') else 'text'
s=["create role anon nologin; create role authenticated nologin; create role service_role nologin bypassrls; create schema auth; create schema storage; create schema extensions; create schema t;",
"create function auth.uid() returns uuid language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'))::uuid $$;",
"create function auth.role() returns text language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim.role', true), ''), (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'role'))::text $$;",
"create function auth.jwt() returns jsonb language sql stable as $$ select coalesce(nullif(current_setting('request.jwt.claim', true), ''), nullif(current_setting('request.jwt.claims', true), ''))::jsonb $$;",
"create table auth.users(id uuid, email text);"]
for e in EN: s.append("create type public.%s as enum (%s);"%(e['typname'],','.join("'"+l.replace("'","''")+"'" for l in e['labels'])))
for k,t in tbl.items():
    s.append('create table %s."%s" (%s);'%(k[0],k[1],', '.join('"%s" %s'%(c[0],coltype(c)) for c in t['cols'])))
open('01_schema.sql','w').write('\n'.join(s)+'\n')
f2=["set check_function_bodies=off;"]
for n in sorted(clos):
    for f in byname[n]:
        f2.append(f['def'].rstrip()+';')
        if not f['anon'] or not f['auth']:
            f2.append('revoke all on function public.%s from public;'%f['sig'].replace('public.',''))
            if f['auth']: f2.append('grant execute on function public.%s to authenticated;'%f['sig'].replace('public.',''))
            if f['anon']: f2.append('grant execute on function public.%s to anon;'%f['sig'].replace('public.',''))
        f2.append('grant execute on function public.%s to service_role;'%f['sig'].replace('public.',''))
for v in views: f2.append('create view public."%s" as %s'%(v['t'],v['def'].rstrip().rstrip(';')+';'))
open('02_funcs.sql','w').write('\n'.join(f2)+'\n')
# data
os.makedirs('data',exist_ok=True); exp=[]; imp=["set session_replication_role=replica;"]
load=sorted(A|B)
for k in load:
    t=tbl.get(k)
    if not t: continue
    n=max(t['n'],0); avg=t['sz']/max(n,1)
    lim = 'all' if 0<=n<5000 and t['sz']<30e6 else ('300' if k in A else '3000')
    if avg>50000 and lim!='all': lim='40'
    if lim=='all' and t['sz']>30e6: lim='300'
    q='select * from %s."%s"'%k + ('' if lim=='all' else ' limit '+lim)
    exp.append("\\copy (%s) to 'data/%s.%s.copy'"%(q,k[0],k[1]))
    imp.append("\\copy %s.\"%s\" from 'data/%s.%s.copy'"%(k[0],k[1],k[0],k[1]))
open('exp.psql','w').write('\n'.join(exp)+'\n'); open('03_load.psql','w').write('\n'.join(imp)+'\n')
# policies
def cre(p,q=None,w=None):
    q=p['qual'] if q is None else q; w=p['with_check'] if w is None else w
    roles=p['roles'].strip('{}').split(',') if isinstance(p['roles'],str) else p['roles']
    st='create policy "%s" on %s."%s" as %s for %s to %s'%(p['policyname'].replace('"','""'),p['schemaname'],p['tablename'],p['permissive'],p['cmd'],', '.join(roles))
    if q: st+=' using (%s)'%q
    if w: st+=' with check (%s)'%w
    return st+';'
ps=[]
for k in sorted(A): ps.append('alter table %s."%s" enable row level security; grant all on %s."%s" to anon, authenticated, service_role;'%(k+k))
for p in polA: ps.append(cre(p))
ps.append("grant usage on schema public, storage, auth, t, extensions to anon, authenticated, service_role; grant select on all tables in schema public, storage to anon, authenticated, service_role;")
open('04_policies.sql','w').write('\n'.join(ps)+'\n')
# alters (production SQL)
al=[]
for c in CH:
    st='ALTER POLICY "%s" ON %s."%s"'%(c['policyname'].replace('"','""'),c['schemaname'],c['tablename'])
    if 'qual' in c['new']: st+=' USING (%s)'%c['new']['qual']
    if 'with_check' in c['new']: st+=' WITH CHECK (%s)'%c['new']['with_check']
    al.append({'s':c['schemaname'],'t':c['tablename'],'p':c['policyname'],'sql':st+';'})
json.dump(al,open('alters.json','w'))
json.dump({'A':sorted(A),'B':sorted(B),'clos':sorted(clos),'views':[v['t'] for v in views]},open('sets.json','w'))
print('A',len(A),'B',len(B),'load',len(load),'funcs',len(clos),'views',[v['t'] for v in views],'polA',len(polA))
