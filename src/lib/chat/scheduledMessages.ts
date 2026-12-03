import { supabase } from '@/integrations/supabase/client';

export interface PendingScheduledMessage {
  id: string;
  message: string;
  scheduled_at: string;
  status: string;
  created_by: string | null;
}

export async function listPendingScheduledMessages(phone: string, whatsappNumberId: string | null) {
  let query = supabase.from('scheduled_messages')
    .select('id,message,scheduled_at,status,created_by')
    .eq('phone', phone)
    .eq('status', 'pending')
    .order('scheduled_at', { ascending: true })
    .limit(50);
  query = whatsappNumberId ? query.eq('whatsapp_number_id', whatsappNumberId) : query.is('whatsapp_number_id', null);
  const { data, error } = await query;
  if (error) throw error;
  return (data || []) as PendingScheduledMessage[];
}

export async function createScheduledMessage(input: {
  phone: string;
  message: string;
  scheduledAt: string;
  whatsappNumberId: string | null;
  createdBy: string | null;
}) {
  const { error } = await supabase.from('scheduled_messages').insert({
    phone: input.phone,
    message: input.message,
    scheduled_at: input.scheduledAt,
    whatsapp_number_id: input.whatsappNumberId,
    created_by: input.createdBy,
  });
  if (error) throw error;
}

export async function updatePendingScheduledMessage(id: string, message: string, scheduledAt: string) {
  const { data, error } = await supabase.from('scheduled_messages')
    .update({ message, scheduled_at: scheduledAt })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Esta mensagem já está sendo enviada ou foi cancelada. Atualize a lista.');
}

export async function cancelPendingScheduledMessage(id: string) {
  const { data, error } = await supabase.from('scheduled_messages')
    .update({ status: 'cancelled' })
    .eq('id', id)
    .eq('status', 'pending')
    .select('id')
    .maybeSingle();
  if (error) throw error;
  if (!data) throw new Error('Esta mensagem já está sendo enviada ou foi cancelada. Atualize a lista.');
}
