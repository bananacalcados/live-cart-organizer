import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

// Rules approved for PDV mobile push recipients, checked in a disposable database.
const files = readdirSync("drizzle/migrations").filter((f) => f.includes("pos_mobile_push") && !f.includes("policy_tidy")).sort();
const A = "00000000-0000-0000-0000-00000000000a", B = "00000000-0000-0000-0000-00000000000b", NOHOURS = "00000000-0000-0000-0000-00000000000c";
const N1 = "00000000-0000-0000-0000-000000000101", N2 = "00000000-0000-0000-0000-000000000102", N3 = "00000000-0000-0000-0000-000000000103";
const S1 = "00000000-0000-0000-0000-000000000201", S2 = "00000000-0000-0000-0000-000000000202", S3 = "00000000-0000-0000-0000-000000000203", S4 = "00000000-0000-0000-0000-000000000204";
const U1 = "00000000-0000-0000-0000-000000000301";
const sql = `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
CREATE SCHEMA auth; CREATE FUNCTION auth.uid() RETURNS uuid LANGUAGE sql AS $$ SELECT nullif(current_setting('test.uid',true),'')::uuid $$;
CREATE SCHEMA net; CREATE FUNCTION net.http_post(url text,headers jsonb,body jsonb,timeout_milliseconds int) RETURNS bigint LANGUAGE sql AS $$ SELECT 1::bigint $$;
CREATE TABLE app_settings(id uuid DEFAULT gen_random_uuid(),key text UNIQUE,value jsonb,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
CREATE TABLE pos_stores(id uuid PRIMARY KEY,name text);
CREATE TABLE pos_sellers(id uuid PRIMARY KEY,store_id uuid,name text,is_active boolean,linked_user_id uuid);
CREATE TABLE whatsapp_numbers(id uuid PRIMARY KEY,label text);
CREATE TABLE pos_store_whatsapp_numbers(store_id uuid,whatsapp_number_id uuid);
CREATE TABLE chat_contacts(phone text,display_name text,custom_name text);
CREATE TABLE chat_conversation_assignments(phone text,whatsapp_number_id uuid,assigned_to uuid);
CREATE TABLE whatsapp_conversations(phone text,instance_key uuid,sender_name text,is_group boolean DEFAULT false,last_outgoing_at timestamptz,nm_last_outgoing_at timestamptz);
CREATE TABLE whatsapp_messages(id uuid PRIMARY KEY,phone varchar,message text,direction varchar,is_group boolean DEFAULT false,is_mass_dispatch boolean DEFAULT false,channel text DEFAULT 'whatsapp',source text DEFAULT 'manual',media_type varchar DEFAULT 'text',whatsapp_number_id uuid,sender_name text,created_at timestamptz DEFAULT now());
CREATE TABLE internal_function_secrets(key text,value text);
CREATE FUNCTION is_team_member(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION has_module_access(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION has_role(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION mobile_instagram_is_direct(p_message text,p_source text) RETURNS boolean LANGUAGE sql AS $$ SELECT coalesce(p_message,'') NOT LIKE '💬 Comentário%' $$;
${files.map((f) => readFileSync(`drizzle/migrations/${f}`, "utf8")).join("\n")}
INSERT INTO pos_stores VALUES('${A}','A'),('${B}','B'),('${NOHOURS}','C');
INSERT INTO whatsapp_numbers VALUES('${N1}','Loja A'),('${N2}','Loja B'),('${N3}','Loja C');
INSERT INTO pos_store_whatsapp_numbers VALUES('${A}','${N1}'),('${B}','${N2}'),('${NOHOURS}','${N3}');
INSERT INTO pos_sellers VALUES('${S1}','${A}','Ana',true,'${U1}'),('${S2}','${A}','Bia',true,null),('${S3}','${B}','Cris',true,null),('${S4}','${NOHOURS}','Duda',true,null);
INSERT INTO pos_store_business_hours(store_id,weekday,opens_at,closes_at) SELECT s,d,'00:00','23:59:59.999' FROM unnest(ARRAY['${A}','${B}']::uuid[]) s, generate_series(0,6) d;
INSERT INTO pos_push_devices(user_id,store_id,seller_id,seller_key,endpoint,p256dh,auth_key) VALUES
 ('${U1}','${A}','${S1}','${U1}','https://push/ana',repeat('k',60),repeat('a',16)),
 ('${U1}','${A}','${S2}','${S2}','https://push/bia',repeat('k',60),repeat('a',16)),
 ('${U1}','${B}','${S3}','${S3}','https://push/cris',repeat('k',60),repeat('a',16)),
 ('${U1}','${NOHOURS}','${S4}','${S4}','https://push/duda',repeat('k',60),repeat('a',16));
INSERT INTO whatsapp_messages(id,phone,message,direction,whatsapp_number_id,is_group,is_mass_dispatch,channel) VALUES
 ('00000000-0000-0000-0000-000000000001','5533999990001','Oi quero o tênis','incoming','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000002','5533999990002','Oi','incoming','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000003','120363@g.us','grupo','incoming','${N1}',true,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000004','5533999990004','resposta disparo','incoming','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000005','ig_1','💬 Comentário na live: quero','incoming','${N1}',false,false,'instagram'),
 ('00000000-0000-0000-0000-000000000006','ig_2','oi pelo direct','incoming','${N1}',false,false,'instagram'),
 ('00000000-0000-0000-0000-000000000007','5533999990007','oi loja c','incoming','${N3}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000008','5533999990008','minha','outgoing','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000009','5533999990009','oi','incoming','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000010','5533999990010','oi','incoming','${N1}',false,false,'whatsapp'),
 ('00000000-0000-0000-0000-000000000011','5533999990011','oi','incoming','${N1}',false,false,'whatsapp');
INSERT INTO whatsapp_messages(id,phone,message,direction,whatsapp_number_id,is_mass_dispatch,created_at) VALUES
 ('00000000-0000-0000-0000-000000000041','5533999990004','promo','outgoing','${N1}',true,now()-interval '1 hour'),
 ('00000000-0000-0000-0000-000000000042','5533999990011','promo antiga','outgoing','${N1}',true,now()-interval '3 days'),
 ('00000000-0000-0000-0000-000000000043','5533999990010','promo','outgoing','${N1}',true,now()-interval '2 hours'),
 ('00000000-0000-0000-0000-000000000044','5533999990010','resposta da vendedora','outgoing','${N1}',false,now()-interval '1 hour');
INSERT INTO whatsapp_conversations(phone,instance_key,last_outgoing_at,nm_last_outgoing_at) VALUES('5533999990004','${N1}',now(),now()-interval '1 day');
INSERT INTO whatsapp_conversations(phone,instance_key,last_outgoing_at,nm_last_outgoing_at) VALUES('5533999990010','${N1}',now(),null);
INSERT INTO chat_conversation_assignments VALUES('5533999990002','${N1}','${U1}'),('5533999990009','${N1}','${S2}'),
 ('5533999990001','${N2}','00000000-0000-0000-0000-000000000999');
INSERT INTO whatsapp_messages(id,phone,message,direction,whatsapp_number_id) VALUES('00000000-0000-0000-0000-000000000012','5533999990001','oi B','incoming','${N2}');
CREATE FUNCTION t(p uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT coalesce(jsonb_agg(endpoint ORDER BY endpoint),'[]') FROM pos_push_targets(p,5) $$;
CREATE TABLE r(k text,v jsonb);
INSERT INTO r VALUES('off',t('00000000-0000-0000-0000-000000000001'));
UPDATE app_settings SET value='"on"' WHERE key='pos_mobile_push';
INSERT INTO r VALUES('unassigned',t('00000000-0000-0000-0000-000000000001'));
INSERT INTO r VALUES('rate',t('00000000-0000-0000-0000-000000000001'));
INSERT INTO r VALUES('assigned',t('00000000-0000-0000-0000-000000000002'));
INSERT INTO r VALUES('group',t('00000000-0000-0000-0000-000000000003'));
INSERT INTO r VALUES('seller_no_link',t('00000000-0000-0000-0000-000000000009'));
INSERT INTO r VALUES('old_assign',t('00000000-0000-0000-0000-000000000012'));
INSERT INTO r VALUES('nm_null',t('00000000-0000-0000-0000-000000000010'));
INSERT INTO r VALUES('old_dispatch',t('00000000-0000-0000-0000-000000000011'));
INSERT INTO r VALUES('dispatch',t('00000000-0000-0000-0000-000000000004'));
INSERT INTO r VALUES('igcomment',t('00000000-0000-0000-0000-000000000005'));
UPDATE pos_push_devices SET open_phone='ig_2',open_number_id='${N1}',open_until=now()+interval '5 min' WHERE endpoint='https://push/ana';
UPDATE pos_push_devices SET paused=true WHERE endpoint='https://push/cris';
INSERT INTO r VALUES('igdirect_open',t('00000000-0000-0000-0000-000000000006'));
INSERT INTO r VALUES('nohours',t('00000000-0000-0000-0000-000000000007'));
INSERT INTO r VALUES('outgoing',t('00000000-0000-0000-0000-000000000008'));
INSERT INTO r SELECT 'stats',jsonb_object_agg(reason,n) FROM pos_push_skip_stats;
SELECT jsonb_object_agg(k,v) FROM r;`;

describe("PDV mobile push recipients — isolated database", () => {
  let r: Record<string, any>;
  beforeAll(() => { const out = execFileSync("bash", ["src/test/runEventShippingIsolated.sh"], { input: sql, encoding: "utf8" }).trim().split("\n"); r = JSON.parse(out.at(-1) || "{}"); }, 60000);
  it("switch off sends nothing", () => expect(r.off).toEqual([]));
  it("unassigned conversation goes to sellers of the instance's store only", () => expect(r.unassigned).toEqual(["https://push/ana", "https://push/bia"]));
  it("same conversation within the gap is grouped (no second push)", () => expect(r.rate).toEqual([]));
  it("assigned conversation goes only to the responsible seller", () => expect(r.assigned).toEqual(["https://push/ana"]));
  it("groups never notify", () => expect(r.group).toEqual([]));
  it("shared login: seller without linked user is matched by her seller id", () => expect(r.seller_no_link).toEqual(["https://push/bia"]));
  it("old assignment whose seller has no device falls back to the store's sellers", () => expect(r.old_assign).toEqual(["https://push/cris"]));
  it("missing summary marker is not treated as a dispatch", () => expect(r.nm_null).toEqual(["https://push/ana", "https://push/bia"]));
  it("dispatch older than 48h does not block", () => expect(r.old_dispatch).toEqual(["https://push/ana", "https://push/bia"]));
  it("skip reasons are counted", () => { expect(r.stats.disparo).toBe(1); expect(r.stats.atribuida_sem_aparelho).toBe(1); expect(r.stats.fora_horario).toBe(1); });
  it("replies to mass dispatch never notify", () => expect(r.dispatch).toEqual([]));
  it("instagram comments never notify", () => expect(r.igcomment).toEqual([]));
  it("instagram direct notifies, except the device with that chat open", () => expect(r.igdirect_open).toEqual(["https://push/bia"]));
  it("store without business hours never notifies", () => expect(r.nohours).toEqual([]));
  it("our own messages never notify", () => expect(r.outgoing).toEqual([]));
});
