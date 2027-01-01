// Envia as fotos por cor (product_color_photos) para o anúncio da Shopify.
// Só acrescenta: nunca apaga, troca ou reordena mídia existente. Cada foto é
// reservada no banco ANTES do envio; resposta incerta não é repetida.
import { buildPhotoPlan, mediaInputs, type PhotoRow } from "./shopify-photo-plan.ts";

const API = "2026-07";
type Result = Record<string, unknown> & { success: boolean; status?: number };

export async function pushColorPhotos(db: any, masterId: string, dryRun: boolean): Promise<Result> {
  const domain = Deno.env.get("SHOPIFY_STORE_DOMAIN") || Deno.env.get("SHOPIFY_DOMAIN");
  const token = Deno.env.get("SHOPIFY_ACCESS_TOKEN");
  if (!domain || !token) return { success: false, error: "Credenciais Shopify não configuradas" };

  const [{ data: master }, { data: photos, error: photoError }, { data: variants }, { data: codes }] = await Promise.all([
    db.from("products_master").select("id,name,shopify_product_id").eq("id", masterId).maybeSingle(),
    db.from("product_color_photos")
      .select("id,color_key,url_full,url_medium,position,created_at,shopify_sent_product_id,source")
      .eq("master_id", masterId).order("position").order("id").limit(400),
    db.from("product_variants").select("color,shopify_variant_id").eq("master_id", masterId).order("color").order("id").limit(300),
    db.from("product_color_codes").select("color,color_key").eq("master_id", masterId).limit(200),
  ]);
  if (!master) return { success: false, error: "Produto não encontrado", status: 404 };
  if (!master.shopify_product_id) return { success: false, error: "Produto ainda não está na Shopify" };
  if (photoError) return { success: false, error: "Não foi possível ler as fotos do produto" };
  const productId = String(master.shopify_product_id);
  const productGid = `gid://shopify/Product/${productId}`;
  const adminUrl = `https://${domain}/admin/products/${productId}`;
  if (!photos?.length) return { success: true, to_send: 0, sent: 0, by_color: {}, admin_url: adminUrl, message: "Este produto não tem fotos por cor no cadastro." };

  const call = async (query: string, variables: Record<string, unknown> = {}) => {
    const response = await fetch(`https://${domain}/admin/api/${API}/graphql.json`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
      body: JSON.stringify({ query, variables }),
    });
    return { response, json: await response.json() };
  };
  const read = async (query: string, variables: Record<string, unknown> = {}) => {
    for (let attempt = 0; attempt < 4; attempt++) {
      const { response, json } = await call(query, variables);
      const throttled = response.status === 429 || (json.errors || []).some((e: any) => e?.extensions?.code === "THROTTLED");
      if (throttled) { await new Promise((resolve) => setTimeout(resolve, 1000 * (attempt + 1))); continue; }
      if (!response.ok || json.errors?.length) throw new Error(`Shopify: ${json.errors?.map((e: any) => e.message).join("; ") || response.status}`);
      return json.data;
    }
    throw new Error("Shopify: limite de requisições durante a leitura");
  };

  const data = await read(
    `query($id:ID!){product(id:$id){id title media(first:250){nodes{id} pageInfo{hasNextPage}} variants(first:250){nodes{id media(first:1){nodes{id}}} pageInfo{hasNextPage}}}}`,
    { id: productGid },
  );
  const product = data.product;
  if (!product) return { success: false, error: "Produto não existe mais na Shopify", status: 404 };
  if (product.media.pageInfo.hasNextPage || product.variants.pageInfo.hasNextPage) {
    return { success: false, error: "Anúncio acima de 250 fotos ou variações; precisa de conferência" };
  }
  const before = new Set<string>(product.media.nodes.map((node: any) => node.id));
  const plan = buildPhotoPlan({
    photos: photos as PhotoRow[], variants: variants || [], codes: codes || [], productId, productName: master.name,
    shopVariants: product.variants.nodes.map((node: any) => ({ id: node.id, hasMedia: node.media.nodes.length > 0 })),
    existingMedia: before.size,
  });
  const base = {
    shopify_product_name: product.title, admin_url: adminUrl, to_send: plan.batch.length, by_color: plan.byColor,
    variants_to_tag: plan.variantTargets.length, already_there: before.size, remaining: plan.remaining,
  };
  if (plan.full) return { success: false, ...base, error: "O anúncio já está no limite de 250 fotos da Shopify" };

  if (dryRun) {
    // Confere, sem gravar nada, se a Shopify ainda aceita o formato usado no envio.
    const schema = await read(`{v:__type(name:"ProductVariantsBulkInput"){inputFields{name}} m:__type(name:"Mutation"){fields{name args{name}}}}`);
    const hasArg = (name: string) => (schema.m?.fields || []).find((f: any) => f.name === name)?.args?.some((a: any) => a.name === "media");
    const apiOk = !!(schema.v?.inputFields || []).some((f: any) => f.name === "mediaSrc") && !!hasArg("productVariantsBulkUpdate") && !!hasArg("productUpdate");
    if (!apiOk) return { success: false, ...base, error: "A Shopify mudou a forma de receber fotos; o envio precisa de ajuste" };
    return { success: true, dry_run: true, ...base };
  }
  if (!plan.batch.length) return { success: true, ...base, sent: 0, message: "Nenhuma foto nova para enviar." };

  // Reserva antes de enviar: dois cliques ou uma resposta incerta nunca duplicam foto.
  const { data: claimedRows, error: claimError } = await db.from("product_color_photos")
    .update({ shopify_sent_product_id: productId })
    .in("id", plan.batch.map((photo) => photo.id))
    .or(`shopify_sent_product_id.is.null,shopify_sent_product_id.neq.${productId}`)
    .select("id");
  if (claimError) return { success: false, ...base, error: "Não foi possível reservar as fotos para envio" };
  const claimed = new Set<string>((claimedRows || []).map((row: any) => row.id));
  const batch = plan.batch.filter((photo) => claimed.has(photo.id));
  if (!batch.length) return { success: true, ...base, sent: 0, message: "As fotos já estão sendo enviadas por outra pessoa." };
  const media = mediaInputs(batch, master.name, plan.labels);
  const targets = plan.variantTargets.filter((target) => claimed.has(target.photoId)).map(({ id, mediaSrc }) => ({ id, mediaSrc }));
  const release = () => db.from("product_color_photos").update({ shopify_sent_product_id: null })
    .in("id", batch.map((photo) => photo.id)).eq("shopify_sent_product_id", productId);

  let outcome: any;
  try {
    const { response, json } = targets.length
      ? await call(`mutation($pid:ID!,$v:[ProductVariantsBulkInput!]!,$m:[CreateMediaInput!]){productVariantsBulkUpdate(productId:$pid,variants:$v,media:$m){product{id} userErrors{field message}}}`,
        { pid: productGid, v: targets, m: media })
      : await call(`mutation($p:ProductUpdateInput!,$m:[CreateMediaInput!]){productUpdate(product:$p,media:$m){product{id} userErrors{field message}}}`,
        { p: { id: productGid }, m: media });
    if (response.status >= 500) throw new Error(`Shopify ${response.status}`);
    if (!response.ok || json.errors?.length) {
      await release(); // recusado antes de executar
      return { success: false, ...base, sent: 0, error: `Shopify recusou o envio: ${json.errors?.map((e: any) => e.message).join("; ") || response.status}` };
    }
    outcome = json.data?.productVariantsBulkUpdate || json.data?.productUpdate;
  } catch (error) {
    console.error("shopify-photo-push incerto", error instanceof Error ? error.message : "erro");
    return { success: false, ...base, sent: 0, uncertain: true, error: "A Shopify não confirmou o envio. Abra o anúncio e confira as fotos antes de tentar de novo; elas não serão reenviadas sozinhas." };
  }
  if (!outcome || outcome.userErrors?.length) {
    await release();
    return { success: false, ...base, sent: 0, error: `Shopify recusou o envio: ${outcome?.userErrors?.map((e: any) => e.message).join("; ") || "sem resposta"}` };
  }
  return {
    success: true, ...base, sent: media.length, variants_tagged: targets.length,
    message: `${media.length} foto(s) enviada(s) para a Shopify. As fotos que já estavam lá não foram alteradas.`,
  };
}
