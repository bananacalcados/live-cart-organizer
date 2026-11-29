import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { beforeAll, describe, expect, it } from "vitest";

// Rules approved for PDV mobile push recipients, checked in a disposable database.
const file = process.env.PUSH_SQL || `drizzle/migrations/${readdirSync("drizzle/migrations").find((f) => f.includes("pos_mobile_push"))}`;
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
CREATE TABLE whatsapp_messages(id uuid PRIMARY KEY,phone varchar,message text,direction varchar,is_group boolean DEFAULT false,is_mass_dispatch boolean DEFAULT false,channel text DEFAULT 'whatsapp',source text DEFAULT 'manual',media_type varchar DEFAULT 'text',whatsapp_number_id uuid,sender_name text);
CREATE TABLE internal_function_secrets(key text,value text);
CREATE FUNCTION is_team_member(uuid) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION has_module_access(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION has_role(uuid,text) RETURNS boolean LANGUAGE sql AS $$ SELECT true $$;
CREATE FUNCTION mobile_instagram_is_direct(p_message text,p_source text) RETURNS boolean LANGUAGE sql AS $$ SELECT coalesce(p_message,'') NOT LIKE '💬 Comentário%' $$;
${readFileSync(file, "utf8")}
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
 ('00000000-0000-0000-0000-000000000008','5533999990008','minha','outgoing','${N1}',false,false,'whatsapp');
INSERT INTO whatsapp_conversations(phone,instance_key,last_outgoing_at,nm_last_outgoing_at) VALUES('5533999990004','${N1}',now(),now()-interval '1 day');
INSERT INTO chat_conversation_assignments VALUES('5533999990002','${N1}','${U1}');
CREATE FUNCTION t(p uuid) RETURNS jsonb LANGUAGE sql AS $$ SELECT coalesce(jsonb_agg(endpoint ORDER BY endpoint),'[]') FROM pos_push_targets(p,5) $$;
CREATE TABLE r(k text,v jsonb);
INSERT INTO r VALUES('off',t('00000000-0000-0000-0000-000000000001'));
UPDATE app_settings SET value='"on"' WHERE key='pos_mobile_push';
INSERT INTO r VALUES('unassigned',t('00000000-0000-0000-0000-000000000001'));
INSERT INTO r VALUES('rate',t('00000000-0000-0000-0000-000000000001'));
INSERT INTO r VALUES('assigned',t('00000000-0000-0000-0000-000000000002'));
INSERT INTO r VALUES('group',t('00000000-0000-0000-0000-000000000003'));
INSERT INTO r VALUES('dispatch',t('00000000-0000-0000-0000-000000000004'));
INSERT INTO r VALUES('igcomment',t('00000000-0000-0000-0000-000000000005'));
UPDATE pos_push_devices SET open_phone='ig_2',open_number_id='${N1}',open_until=now()+interval '5 min' WHERE endpoint='https://push/ana';
UPDATE pos_push_devices SET paused=true WHERE endpoint='https://push/cris';
INSERT INTO r VALUES('igdirect_open',t('00000000-0000-0000-0000-000000000006'));
INSERT INTO r VALUES('nohours',t('00000000-0000-0000-0000-000000000007'));
INSERT INTO r VALUES('outgoing',t('00000000-0000-0000-0000-000000000008'));
SELECT jsonb_object_agg(k,v) FROM r;`;

describe("PDV mobile push recipients — isolated database", () => {
  let r: Record<string, string[]>;
  beforeAll(() => { const out = execFileSync("bash", ["src/test/runEventShippingIsolated.sh"], { input: sql, encoding: "utf8" }).trim().split("\n"); r = JSON.parse(out.at(-1) || "{}"); }, 60000);
  it("switch off sends nothing", () => expect(r.off).toEqual([]));
  it("unassigned conversation goes to sellers of the instance's store only", () => expect(r.unassigned).toEqual(["https://push/ana", "https://push/bia"]));
  it("same conversation within the gap is grouped (no second push)", () => expect(r.rate).toEqual([]));
  it("assigned conversation goes only to the responsible seller", () => expect(r.assigned).toEqual(["https://push/ana"]));
  it("groups never notify", () => expect(r.group).toEqual([]));
  it("replies to mass dispatch never notify", () => expect(r.dispatch).toEqual([]));
  it("instagram comments never notify", () => expect(r.igcomment).toEqual([]));
  it("instagram direct notifies, except the device with that chat open", () => expect(r.igdirect_open).toEqual(["https://push/bia"]));
  it("store without business hours never notifies", () => expect(r.nohours).toEqual([]));
  it("our own messages never notify", () => expect(r.outgoing).toEqual([]));
});
