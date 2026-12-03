import { cn } from "@/lib/utils";
import { readReferral } from "@/lib/chat/referralCard";

interface Props {
  referral: any;
}

const STYLE_MAP: Record<string, { icon: string; label: string; color: string; border: string; bg: string }> = {
  ad: { icon: '📣', label: 'Via Anúncio', color: 'text-blue-600 dark:text-blue-400', border: 'border-blue-200 dark:border-blue-800', bg: 'bg-blue-50 dark:bg-blue-950/40' },
  comment: { icon: '💬', label: 'Veio de Comentário', color: 'text-emerald-600 dark:text-emerald-400', border: 'border-emerald-200 dark:border-emerald-800', bg: 'bg-emerald-50 dark:bg-emerald-950/40' },
  story_reply: { icon: '📷', label: 'Resposta ao Story', color: 'text-pink-600 dark:text-pink-400', border: 'border-pink-200 dark:border-pink-800', bg: 'bg-pink-50 dark:bg-pink-950/40' },
  story_mention: { icon: '📷', label: 'Menção no Story', color: 'text-pink-600 dark:text-pink-400', border: 'border-pink-200 dark:border-pink-800', bg: 'bg-pink-50 dark:bg-pink-950/40' },
  reel: { icon: '🎬', label: 'Reel', color: 'text-purple-600 dark:text-purple-400', border: 'border-purple-200 dark:border-purple-800', bg: 'bg-purple-50 dark:bg-purple-950/40' },
  shared_post: { icon: '📮', label: 'Post Compartilhado', color: 'text-orange-600 dark:text-orange-400', border: 'border-orange-200 dark:border-orange-800', bg: 'bg-orange-50 dark:bg-orange-950/40' },
};

export function InstagramReferralCard({ referral }: Props) {
  const view = readReferral(referral);
  if (!view) return null;
  const style = STYLE_MAP[view.kind];

  return (
    <div className={cn("mb-2 rounded-md border overflow-hidden", style.border, style.bg)}>
      {view.mediaUrl && (
        <img
          src={view.mediaUrl}
          alt={style.label}
          className="w-full max-h-[150px] object-cover"
          loading="lazy"
          onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }}
        />
      )}
      {view.videoUrl && !view.mediaUrl && (
        <div className="relative">
          <video
            src={view.videoUrl}
            className="w-full max-h-[150px] object-cover"
            muted
            playsInline
            preload="metadata"
          />
          <div className="absolute inset-0 flex items-center justify-center pointer-events-none">
            <span className="flex h-9 w-9 items-center justify-center rounded-full bg-black/50 text-white text-sm">▶</span>
          </div>
        </div>
      )}
      <div className="px-2.5 py-1.5">
        <span className={cn("text-[10px] font-semibold uppercase tracking-wide", style.color)}>
          {style.icon} {style.label}
        </span>
        {view.headline && (
          <p className="text-xs font-medium text-foreground leading-tight mt-0.5">{view.headline}</p>
        )}
        {view.body && (
          <p className="text-[11px] text-muted-foreground mt-0.5 line-clamp-2">{view.body}</p>
        )}
        {view.link && (
          <a href={view.link} target="_blank" rel="noopener noreferrer" className="text-[10px] text-blue-500 hover:underline mt-1 block truncate">
            Ver original ↗
          </a>
        )}
      </div>
    </div>
  );
}