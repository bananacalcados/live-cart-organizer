CREATE ROLE anon;CREATE ROLE authenticated;CREATE ROLE service_role;
CREATE TABLE pos_stores(id uuid PRIMARY KEY,name text,is_active boolean,is_simulation boolean);
CREATE TABLE products_master(id uuid PRIMARY KEY,name text,sku_root text,is_active boolean,cost_price numeric,sale_price numeric);
CREATE TABLE product_variants(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),master_id uuid,sku text UNIQUE,gtin text UNIQUE,color text,size text,is_active boolean DEFAULT true,cost_price_override numeric,sale_price_override numeric,updated_at timestamptz,last_sync_source text,tiny_variant_id text);
CREATE TABLE pos_products(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),store_id uuid,name text,sku text,parent_sku text,barcode text NOT NULL,color text,size text,variant text,cost_price numeric,price numeric,stock numeric,is_active boolean,updated_at timestamptz DEFAULT now(),tiny_id bigint);
CREATE UNIQUE INDEX ON pos_products(store_id,sku,variant) WHERE sku IS NOT NULL AND sku<>'';
CREATE FUNCTION is_sync_in_progress() RETURNS boolean LANGUAGE sql STABLE AS $$ SELECT COALESCE(current_setting('app.sync_in_progress', true),'off')='on' $$;
-- trigger existente de catálogo -> lojas (versão de produção)
CREATE FUNCTION sync_variant_to_pos() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN
  IF is_sync_in_progress() THEN RETURN NEW; END IF;
  PERFORM set_config('app.sync_in_progress','on',true);
  UPDATE pos_products pp SET sku=COALESCE(NEW.sku,pp.sku), barcode=COALESCE(NEW.gtin,pp.barcode)
   WHERE (OLD.gtin<>'' AND pp.barcode=OLD.gtin) OR (OLD.sku<>'' AND pp.sku=OLD.sku);
  PERFORM set_config('app.sync_in_progress','off',true); RETURN NEW; END $$;
CREATE TRIGGER trg_variant_to_pos AFTER UPDATE OF sku,gtin ON product_variants FOR EACH ROW EXECUTE FUNCTION sync_variant_to_pos();
INSERT INTO pos_stores VALUES('00000000-0000-0000-0000-00000000000a','Perola',true,false),('00000000-0000-0000-0000-00000000000b','Centro',true,false),('00000000-0000-0000-0000-00000000000c','Site',true,false),('00000000-0000-0000-0000-00000000000d','Simul',true,true);
INSERT INTO products_master VALUES('00000000-0000-0000-0000-0000000000f1','Leila','100313',true,10,99);
