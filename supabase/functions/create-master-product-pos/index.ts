import { withAccessLog } from "../_shared/withAccessLog.ts";
import { requireStaffOrInternal } from "../_shared/staff-or-internal.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { initialStockFor, resolveStockStore } from "./stockEntry.ts";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

Deno.serve(withAccessLog("create-master-product-pos", async (req) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }
// Fase 4 auth: funcionário com módulo ou chamada interna (service_role + x-internal-call).
{ const denied = await requireStaffOrInternal(req, ["inventory"], false); if (denied) return denied; }

  try {
    const { master_id, store_id, all_stores, stock_from_variants } = await req.json();
    if (!master_id) {
      return new Response(JSON.stringify({ error: "master_id required" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!
    );

    const { data: master } = await supabase
      .from("products_master")
      .select("*")
      .eq("id", master_id)
      .single();

    const { data: variants } = await supabase
      .from("product_variants")
      .select("*")
      .eq("master_id", master_id);

    if (!master || !variants?.length) {
      return new Response(JSON.stringify({ error: "Produto/variações não encontrados" }), {
        status: 404,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    // === A2: espelhar catálogo em product_master_data (parent_sku = sku_root) ===
    const parentSku = master.sku_root || `PMSTR-${master.id}`;
    const reasons: string[] = [];
    if (!master.ncm || String(master.ncm).length < 8) reasons.push("NCM ausente/inválido");
    if (!master.cost_price || Number(master.cost_price) <= 0) reasons.push("Custo ausente");
    if (!master.sale_price || Number(master.sale_price) <= 0) reasons.push("Preço de venda ausente");

    await supabase.from("product_master_data").upsert({
      parent_sku: parentSku,
      name: master.name,
      description: master.description,
      brand: master.brand,
      category: master.category,
      classe_produto: master.classe_produto,
      ncm: master.ncm,
      cest: master.cest,
      cfop: master.cfop || null,
      origem: master.origem,
      unidade: master.unidade || "PC",
      cost_price: master.cost_price,
      sale_price: master.sale_price,
      weight_kg: master.weight_kg,
      height_cm: master.height_cm,
      width_cm: master.width_cm,
      length_cm: master.length_cm,
      images: master.images || [],
      shopify_product_id: master.shopify_product_id,
      tiny_product_id: master.tiny_product_id,
      is_active: true,
      needs_review: reasons.length > 0,
      review_reason: reasons.length > 0 ? reasons.join("; ") : null,
    }, { onConflict: "parent_sku" });

    // SEMPRE replica em TODAS as lojas ativas (PDV precisa do produto bipável em todas
    // e a Shopify usa estoque compartilhado entre lojas). O estoque de entrada (NF-e)
    // entra APENAS na loja escolhida (store_id); as demais ficam com estoque ZERADO.
    const { data: stores } = await supabase
      .from("pos_stores")
      .select("id")
      .eq("is_active", true)
      .eq("is_simulation", false)
      .order("name");
    const targetStoreIds: string[] = (stores || []).map((s: any) => s.id);
    // Site/Live fica sempre zerada: entrada vai para a Loja Pérola.
    const stockStoreId: string | null = resolveStockStore(store_id || null);
    let existingUnchanged = 0;

    if (targetStoreIds.length === 0) {
      return new Response(JSON.stringify({ error: "Nenhuma loja PDV cadastrada" }), {
        status: 400,
        headers: { ...corsHeaders, "Content-Type": "application/json" },
      });
    }

    const perStoreResults: Array<{ store_id: string; store_name: string; inserted: number; updated: number; errors: number }> = [];
    let totalInserted = 0;

    for (const targetStoreId of targetStoreIds) {
      const { data: store } = await supabase
        .from("pos_stores")
        .select("id, name")
        .eq("id", targetStoreId)
        .single();

      let inserted = 0;
      let updated = 0;
      let errors = 0;

      for (const v of variants) {
        const cost = v.cost_price_override ?? master.cost_price;
        const sale = v.sale_price_override ?? master.sale_price;
        const vColor = (v.color || "").toString().trim();
        const vSize = (v.size || "").toString().trim();
        const vVariant = `${vColor} ${vSize}`.trim().replace(/\s+/g, " ");
        const skuName = `${master.name} - ${vColor} ${vSize}`.trim().replace(/\s+/g, ' ');
        // Estoque de entrada (NF-e): SÓ entra na loja escolhida (stockStoreId).
        // Nas demais lojas o produto é criado com estoque ZERADO (apenas bipável + estoque compartilhado p/ Shopify).
        const isStockStore = stock_from_variants && (!stockStoreId || targetStoreId === stockStoreId);
        const entryStock = isStockStore ? (Number(v.initial_stock) || 0) : 0;

        // Linha existente nesta loja: mesma regra do banco (variant_pos_product) — código de barras OU SKU,
        // preferindo o código de barras e a linha ativa. Evita inserir duplicado quando a loja tem outro barcode.
        const matchOr = [v.gtin ? `barcode.eq.${v.gtin}` : null, v.sku ? `sku.eq.${v.sku}` : null].filter(Boolean).join(",");
        const { data: candidates } = matchOr
          ? await supabase.from("pos_products").select("id,barcode,is_active,updated_at")
              .eq("store_id", targetStoreId).or(matchOr).limit(20)
          : { data: [] as any[] };
        const existing = (candidates || []).sort((a: any, b: any) =>
          Number(b.barcode === v.gtin) - Number(a.barcode === v.gtin)
          || Number(b.is_active !== false) - Number(a.is_active !== false)
          || String(b.updated_at || "").localeCompare(String(a.updated_at || "")))[0] || null;

        if (existing) {
          const updatePayload: Record<string, any> = {
            name: skuName,
            sku: v.sku,
            parent_sku: parentSku,
            color: vColor || null,
            size: vSize || null,
            variant: vVariant,
            cost_price: cost,
            price: sale,
            is_active: true,
          };
          // Linha já existia: só dados cadastrais; estoque NUNCA é alterado aqui (evita somar duas vezes).
          if (isStockStore && entryStock > 0) existingUnchanged++;
          const { error: upErr } = await supabase
            .from("pos_products")
            .update(updatePayload)
            .eq("id", existing.id);
          if (upErr) {
            console.error(`[${store?.name}] update error:`, upErr);
            errors++;
          } else {
            updated++;
          }
        } else {
          const { data: newRow, error: insErr } = await supabase
            .from("pos_products")
            .insert({
              store_id: targetStoreId,
              name: skuName,
              sku: v.sku,
              parent_sku: parentSku,
              barcode: v.gtin,
              color: vColor || null,
              size: vSize || null,
              variant: vVariant,
              cost_price: cost,
              price: sale,
              stock: initialStockFor(false, entryStock) ?? 0, // só na criação
              is_active: true,
            })
            .select("id")
            .single();
          if (insErr) {
            console.error(`[${store?.name}] insert error:`, insErr);
            errors++;
          } else {
            inserted++;
            totalInserted++;
            if (entryStock > 0 && newRow?.id) {
              const { error: adjErr } = await supabase.from("pos_stock_adjustments").insert({
                store_id: targetStoreId,
                product_id: newRow.id,
                sku: v.sku,
                barcode: v.gtin,
                product_name: skuName,
                direction: "in",
                quantity: entryStock,
                previous_stock: 0,
                new_stock: entryStock,
                movement_type: "entrada",
                reason: "Entrada inicial do cadastro do produto",
              });
              if (adjErr) console.error(`[${store?.name}] adjustment error:`, adjErr);
            }
          }
        }
      }

      perStoreResults.push({
        store_id: targetStoreId,
        store_name: store?.name || targetStoreId,
        inserted,
        updated,
        errors,
      });
    }

    // Marca o master como enviado (mantém marker antigo por compatibilidade)
    await supabase
      .from("products_master")
      .update({ tiny_product_id: `pdv-all-${targetStoreIds.length}` })
      .eq("id", master_id);

    const totalUpdated = perStoreResults.reduce((s, r) => s + r.updated, 0);
    const totalVariants = variants.length;

    return new Response(
      JSON.stringify({
        success: true,
        message: `${totalVariants} variações sincronizadas em ${perStoreResults.length} loja(s) (${totalInserted} novas, ${totalUpdated} atualizadas)`,
        stores: perStoreResults,
        existing_unchanged: existingUnchanged,
      }),
      { headers: { ...corsHeaders, "Content-Type": "application/json" } }
    );
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error(err);
    return new Response(JSON.stringify({ error: msg }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }
}));
