import { withAccessLog } from "../_shared/withAccessLog.ts";
import { extractGroupNameText } from "../_shared/group-name-utils.ts";
import { serve } from "https://deno.land/std@0.168.0/http/server.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2";
import { resolveZApiCredentials } from "../_shared/zapi-credentials.ts";
import { requireUser } from "../_shared/require-user.ts";

const corsHeaders = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
};

/** Extrai apenas os dígitos do JID do grupo (chave estável independente do sufixo). */
function groupDigits(raw: string): string {
  return String(raw || "").replace(/\D/g, "");
}



serve(withAccessLog("zapi-list-groups", async (req) => {
  if (req.method === 'OPTIONS') {
    return new Response(null, { headers: corsHeaders });
  }

  const auth = await requireUser(req);
  if (!auth.ok) return auth.response;

  try {
    const { syncToDb, filterGroupIds, whatsapp_number_id } = await req.json().catch(() => ({ syncToDb: false, filterGroupIds: null, whatsapp_number_id: null }));

    // Resolve credentials from DB or env vars
    const { instanceId, token, clientToken } = await resolveZApiCredentials(whatsapp_number_id);

    // Fetch all groups from Z-API with pagination
    let allGroups: any[] = [];
    let page = 1;
    const pageSize = 100;
    let hasMore = true;

    while (hasMore) {
      const url = `https://api.z-api.io/instances/${instanceId}/token/${token}/groups?page=${page}&pageSize=${pageSize}`;
      const res = await fetch(url, {
        headers: { 'Client-Token': clientToken },
      });

      if (!res.ok) {
        const errData = await res.text();
        console.error('Z-API groups error:', errData);
        // Retorna 200 com success:false em vez de 4xx: a tela trata como aviso
        // (instância offline/assinatura vencida) e nunca quebra a página.
        return new Response(
          JSON.stringify({ success: false, error: 'Failed to fetch groups', details: errData }),
          { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
        );
      }

      const data = await res.json();
      const groups = Array.isArray(data) ? data : [];
      allGroups = allGroups.concat(groups);

      if (groups.length < pageSize) {
        hasMore = false;
      } else {
        page++;
      }

      // Safety cap
      if (allGroups.length >= 500) break;
    }

    // Filter only groups (isGroup === true)
    let groupsOnly = allGroups.filter((g: any) => g.isGroup);

    // If filterGroupIds provided, only process those groups (for campaign-scoped refresh)
    if (filterGroupIds && Array.isArray(filterGroupIds) && filterGroupIds.length > 0) {
      const filterSet = new Set(filterGroupIds);
      groupsOnly = groupsOnly.filter((g: any) => {
        const gId = g.phone || g.id;
        return filterSet.has(gId);
      });
      console.log(`Filtered to ${groupsOnly.length} campaign groups out of ${allGroups.length} total`);
    }

    // Fetch metadata (participant count + photo) for each group
    console.log(`Fetching metadata for ${groupsOnly.length} groups...`);
    
    for (const group of groupsOnly) {
      try {
        const groupPhone = group.phone || group.id;
        const metaUrl = `https://api.z-api.io/instances/${instanceId}/token/${token}/light-group-metadata/${groupPhone}`;
        const metaRes = await fetch(metaUrl, {
          headers: { 'Client-Token': clientToken },
        });
        
        if (metaRes.ok) {
          const metaData = await metaRes.json();
          if (metaData?.participants) {
            group._participantCount = metaData.participants.length;
          } else if (metaData?.participantsCount) {
            group._participantCount = metaData.participantsCount;
          }
          if (!group.imgUrl && !group.profileThumbnail) {
            if (metaData?.profilePictureUrl || metaData?.imgUrl) {
              group.imgUrl = metaData.profilePictureUrl || metaData.imgUrl;
            }
          }
        } else {
          await metaRes.text();
        }
        await new Promise(r => setTimeout(r, 300));
      } catch (err) {
        console.error(`Error fetching metadata for ${group.name}:`, err);
      }
    }

    // If syncToDb, upsert to whatsapp_groups table
    if (syncToDb) {
      const supabaseUrl = Deno.env.get('SUPABASE_URL')!;
      const supabaseKey = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')!;
      const supabase = createClient(supabaseUrl, supabaseKey);

      const rows = groupsOnly.map((g: any) => ({
        group_id: g.phone || g.id,
        group_jid_base: groupDigits(String(g.phone || g.id || '')),
        name: extractGroupNameText(g.name, g.subject, g.Name) || 'Sem nome',
        description: g.description || null,
        photo_url: g.imgUrl || g.profileThumbnail || null,
        participant_count: g._participantCount || g.participants?.length || g.size || 0,
        is_admin: g.isAdmin || false,
        instance_id: instanceId,
        last_synced_at: new Date().toISOString(),
      }));

      if (rows.length > 0) {
        // Get current participant counts for delta tracking
        const { data: existingGroups } = await supabase
          .from('whatsapp_groups')
          .select('id, group_id, instance_id, participant_count')
          .eq('instance_id', instanceId);

        const existingMap = new Map(
          (existingGroups || []).map((g: any) => [`${g.group_id}_${g.instance_id}`, g])
        );

        // Handle orphan records
        const groupIds = rows.map((r: any) => r.group_id);
        const { data: orphanGroups } = await supabase
          .from('whatsapp_groups')
          .select('id, group_id, instance_id')
          .in('group_id', groupIds)
          .is('instance_id', null);

        if (orphanGroups && orphanGroups.length > 0) {
          console.log(`Found ${orphanGroups.length} orphan group records to consolidate`);
          for (const orphan of orphanGroups) {
            const existingSynced = existingMap.get(`${orphan.group_id}_${instanceId}`);
            if (existingSynced) {
              await supabase.rpc('migrate_group_references', { old_id: orphan.id, new_id: existingSynced.id }).catch(() => null);
              const { data: campaigns } = await supabase.from('group_campaigns').select('id, target_groups');
              if (campaigns) {
                for (const camp of campaigns) {
                  const targets = camp.target_groups as string[];
                  if (targets && targets.includes(orphan.id)) {
                    const updated = targets.map((t: string) => t === orphan.id ? existingSynced.id : t);
                    await supabase.from('group_campaigns').update({ target_groups: updated }).eq('id', camp.id);
                  }
                }
              }
              await supabase.from('whatsapp_groups').delete().eq('id', orphan.id);
            } else {
              await supabase.from('whatsapp_groups').update({ instance_id: instanceId }).eq('id', orphan.id);
            }
          }
        }

        // Atualiza nomes nas linhas já existentes casando pelo NÚMERO do grupo
        // (dígitos), independente do sufixo/instance_id — sem trocar id/group_id.
        try {
          const { data: allExisting } = await supabase
            .from('whatsapp_groups')
            .select('id, group_id');
          if (allExisting && allExisting.length > 0) {
            const byDigits = new Map<string, string[]>();
            for (const ex of allExisting as any[]) {
              const d = groupDigits(ex.group_id);
              if (!d) continue;
              const arr = byDigits.get(d) || [];
              arr.push(ex.id);
              byDigits.set(d, arr);
            }
            for (const row of rows) {
              const ids = byDigits.get(groupDigits(row.group_id));
              if (!ids || ids.length === 0) continue;
              await supabase
                .from('whatsapp_groups')
                .update({
                  name: row.name,
                  photo_url: row.photo_url,
                  participant_count: row.participant_count,
                  last_synced_at: row.last_synced_at,
                })
                .in('id', ids);
            }
          }
        } catch (e) {
          console.error('[zapi-list-groups] name refresh falhou:', (e as Error).message);
        }

        // Upsert with previous_participant_count
        const rowsWithPrevious = rows.map((r: any) => {
          const existing = existingMap.get(`${r.group_id}_${r.instance_id}`);
          return { ...r, previous_participant_count: existing?.participant_count || 0 };
        });

        const { error } = await supabase
          .from('whatsapp_groups')
          .upsert(rowsWithPrevious.map((x: any) => ({ ...x, is_active: true })), { onConflict: 'group_id,instance_id', ignoreDuplicates: false });

        if (error) {
          console.error('Error syncing groups to DB:', error);
        } else {
          console.log(`Synced ${rows.length} groups to DB`);
          // Desativa grupos desta instância que não vieram na listagem completa
          // (só quando a listagem não foi filtrada nem cortada pelo teto de 500).
          if (!(filterGroupIds && filterGroupIds.length) && allGroups.length < 500) {
            const live = new Set(rows.map((r: any) => groupDigits(r.group_id)));
            const { data: mine } = await supabase.from('whatsapp_groups')
              .select('id, group_id').eq('instance_id', instanceId).eq('is_active', true);
            const stale = (mine || []).filter((m: any) => !live.has(groupDigits(m.group_id))).map((m: any) => m.id);
            if (stale.length) await supabase.from('whatsapp_groups').update({ is_active: false }).in('id', stale);
          }
          const { data: updatedGroups } = await supabase
            .from('whatsapp_groups')
            .select('id, participant_count')
            .eq('instance_id', instanceId);

          if (updatedGroups && updatedGroups.length > 0) {
            const snapshots = updatedGroups.map((g: any) => ({
              group_id: g.id,
              participant_count: g.participant_count,
            }));
            await supabase.from('whatsapp_group_snapshots').insert(snapshots);
          }
        }
      }
    }

    return new Response(
      JSON.stringify({ success: true, groups: groupsOnly, total: groupsOnly.length }),
      { status: 200, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  } catch (error) {
    console.error('Error listing groups:', error);
    return new Response(
      JSON.stringify({ error: 'Internal server error', details: error.message }),
      { status: 500, headers: { ...corsHeaders, 'Content-Type': 'application/json' } }
    );
  }
}));
