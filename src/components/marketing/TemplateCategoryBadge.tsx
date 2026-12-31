import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { categoryInfo } from "@/lib/marketing/templateGate";

const TONES: Record<string, string> = {
  utility: "border-emerald-500/40 bg-emerald-500/15 text-emerald-700 dark:text-emerald-300",
  marketing: "border-destructive/40 bg-destructive/15 text-destructive",
  auth: "border-blue-500/40 bg-blue-500/15 text-blue-700 dark:text-blue-300",
  unknown: "border-border bg-muted text-muted-foreground",
};

/** Etiqueta da categoria atual do modelo na Meta (Utilidade / Marketing / Autenticação). */
export function TemplateCategoryBadge({ category, className }: { category?: string | null; className?: string }) {
  const info = categoryInfo(category);
  return (
    <Badge variant="outline" className={cn("text-[10px] font-medium", TONES[info.tone], className)} data-testid="template-category-badge">
      {info.label}
    </Badge>
  );
}
