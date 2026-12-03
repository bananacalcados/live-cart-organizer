/** One reading of whatsapp_messages.referral for desktop and mobile cards (Meta CTWA, uazapi externalAdReply, Instagram story/comment). */
export type ReferralKind = 'ad' | 'comment' | 'story_reply' | 'story_mention' | 'reel' | 'shared_post';
export const REFERRAL_LABEL: Record<ReferralKind, { icon: string; label: string }> = {
  ad: { icon: '📣', label: 'Via Anúncio' }, comment: { icon: '💬', label: 'Veio de Comentário' },
  story_reply: { icon: '📷', label: 'Resposta ao Story' }, story_mention: { icon: '📷', label: 'Menção no Story' },
  reel: { icon: '🎬', label: 'Reel' }, shared_post: { icon: '📮', label: 'Post Compartilhado' },
};
export interface ReferralView { kind: ReferralKind; icon: string; label: string; mediaUrl: string | null; videoUrl: string | null; headline: string | null; body: string | null; link: string | null }
const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v : null);
export function readReferral(referral: unknown): ReferralView | null {
  if (!referral || typeof referral !== 'object') return null;
  const r = referral as Record<string, unknown>;
  const kind = String(r.source_type || '') as ReferralKind;
  if (!REFERRAL_LABEL[kind]) return null;
  const link = str(r.source_url);
  return { kind, ...REFERRAL_LABEL[kind], mediaUrl: str(r.media_url) || str(r.thumbnail_url) || str(r.image_url), videoUrl: str(r.video_url),
    headline: str(r.headline), body: str(r.body), link: link && /^https?:\/\//i.test(link) ? link : null };
}
