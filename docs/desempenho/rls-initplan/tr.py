import json,re,collections
P=json.load(open('policies.json'))
NAMES=['auth.uid','auth.role','auth.jwt','has_role','has_module_access','is_team_member','_exchange_desk_staff','can_access_company','escala_lojas_gerente','escala_eh_admin']
CALL=re.compile(r'(?<![\w.])((?:public\.)?(?:'+'|'.join(re.escape(n) for n in NAMES)+r'))\(')
LIT=re.compile(r"'(?:[^']|'')*'")
def mask(e):
    lits=[]
    def r(m): lits.append(m.group(0)); return '\x00%d\x00'%(len(lits)-1)
    return LIT.sub(r,e),lits
def unmask(e,lits): return re.sub(r'\x00(\d+)\x00',lambda m:lits[int(m.group(1))],e)
def close(e,i):  # i = index of '('
    d=0
    for j in range(i,len(e)):
        if e[j]=='(': d+=1
        elif e[j]==')':
            d-=1
            if d==0: return j
    raise ValueError('unbalanced')
WRAPPED_INNER=re.compile(r'\( SELECT (?:public\.)?[\w.]+\((?:[^()]|\([^()]*\))*\)(?: AS \w+)?\)')
def independent(a):
    s=a
    prev=None
    while prev!=s:
        prev=s; s=WRAPPED_INNER.sub('',s)
    s=re.sub(r'\x00\d+\x00','',s)
    s=re.sub(r'::[a-z_][a-z0-9_. ]*(\[\])?','',s)
    return re.fullmatch(r'[\s,()]*',s) is not None
stats=collections.Counter(); dep=collections.Counter()
def T(e):
    out=[];i=0
    while True:
        m=CALL.search(e,i)
        if not m: out.append(e[i:]); break
        op=m.end()-1; cl=close(e,op)
        before=e[:m.start()].rstrip(); after=e[cl+1:]
        wrapped=before.upper().endswith('SELECT') and re.match(r'\s*(AS\s+\w+)?\s*\)',after)
        out.append(e[i:m.start()])
        name=m.group(1)
        if wrapped:
            out.append(e[m.start():cl+1]); stats['already:'+name]+=1
        else:
            args=T(e[op+1:cl])
            if independent(args): out.append('( SELECT %s(%s))'%(name,args)); stats['wrapped:'+name]+=1
            else: out.append('%s(%s)'%(name,args)); stats['rowdep:'+name]+=1; dep[name+'('+re.sub(r'\x00\d+\x00',"'..'",args)+')']+=1
        i=cl+1
    return ''.join(out)
res=[]
for p in P:
    n={}
    for k in ('qual','with_check'):
        e=p[k]
        if not e: continue
        me,l=mask(e); t=unmask(T(me),l)
        if t!=e: n[k]=t
    if n: res.append({**p,'new':n})
json.dump(res,open('changes.json','w'))
print(len(P),'policies;',len(res),'changed; tables',len({(r['schemaname'],r['tablename']) for r in res}), 'storage',sum(1 for r in res if r['schemaname']=='storage'))
for k,v in sorted(stats.items()): print(v,k)
print('--- row dependent calls'); 
for k,v in dep.most_common(40): print(v,k)
import random; random.seed(1)
for r in random.sample(res,6):
    for k,v in r['new'].items(): print('\nOLD',r[k][:400],'\nNEW',v[:500])
