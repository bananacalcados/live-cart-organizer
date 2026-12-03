import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

// Regra do dono: cadastro duplicado com mesmo parent_sku + cor + tamanho é o mesmo produto na conferência.
const mig = readFileSync('drizzle/migrations/0375_expedition_equivalent_codes.sql', 'utf8');
const fns = mig.slice(0, mig.indexOf('ALTER TABLE public.expedition_scan_log'));
const setup = `CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
CREATE TABLE pos_products(sku text,barcode text,color text,size text,parent_sku text);
CREATE TABLE product_variants(id uuid PRIMARY KEY,sku text,gtin text);
CREATE TABLE product_variant_codes(variant_id uuid,code text);
CREATE FUNCTION public._exp_norm(p text) RETURNS text LANGUAGE sql IMMUTABLE AS $$ SELECT lower(regexp_replace(btrim(coalesce(p,'')), '\\s+', '', 'g')) $$;
CREATE FUNCTION public._exp_scan_keys(p_code text) RETURNS text[] LANGUAGE sql STABLE AS $$ SELECT ARRAY[public._exp_norm(p_code)] $$;
INSERT INTO pos_products VALUES
 ('100313-PRETO-38','7890397987724','PRETO','38','100313'),
 ('7909027150732','7909027150732','Preto','38','100313'),
 ('7909027150725','7909027150725','Preto','37','100313'),
 ('7909027150999','7909027150999','Nude','38','100313'),
 ('SEMCOR','111','','38','200'),('OUTRO200','222','','38','200');
INSERT INTO product_variants VALUES('00000000-0000-0000-0000-000000000001','7909027150732','7909027150732');
INSERT INTO product_variant_codes VALUES('00000000-0000-0000-0000-000000000001','S063-38');
${fns}
CREATE FUNCTION ok(s text,b text,c text) RETURNS boolean LANGUAGE sql AS $$ SELECT public._exp_item_codes(s,b) && public._exp_scan_keys(c) $$;`;
const cases: [string, string, string, string, boolean][] = [
  ['a1 caso real EAN da linha B', '100313-PRETO-38', '7890397987724', '7909027150732', true],
  ['a2 caso real etiqueta s063-38', '100313-PRETO-38', '7890397987724', 's063-38', true],
  ['b tamanho diferente', '100313-PRETO-38', '7890397987724', '7909027150725', false],
  ['c cor diferente', '100313-PRETO-38', '7890397987724', '7909027150999', false],
  ['d sem cor não ganha equivalência', 'SEMCOR', '111', '222', false],
  ['e código idêntico', '100313-PRETO-38', '7890397987724', '7890397987724', true],
];
describe('equivalência de cadastro na conferência', () => {
  const program = setup + cases.map(([n, s, b, c]) => `SELECT json_build_object('n',${`'${n}'`},'v',ok('${s}','${b}','${c}'));`).join('\n');
  const out = execFileSync('bash', ['src/test/runEventShippingIsolated.sh'], { input: program, encoding: 'utf8' })
    .trim().split('\n').filter((l) => l.startsWith('{')).map((l) => JSON.parse(l));
  for (const [n, , , , exp] of cases) it(n, () => expect(out.find((o) => o.n === n)?.v).toBe(exp));
});
