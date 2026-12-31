import { MessageCircle, User } from "lucide-react";
import { Button } from "@/components/ui/button";
import { formatContactPhone, type ContactCard } from "@/lib/chat/contactCard";

interface Props {
  cards: ContactCard[];
  /** Abre a conversa com o número do contato. Sem ele, mostra só os dados. */
  onOpen?: (phone: string, name?: string | null) => void;
}

export function ContactCardMessage({ cards, onOpen }: Props) {
  return (
    <div className="space-y-2">
      {cards.map((card, i) => (
        <div key={i} className="min-w-[200px]">
          <div className="flex items-center gap-2">
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-muted text-muted-foreground">
              <User className="h-4 w-4" />
            </span>
            <span className="font-semibold break-words [overflow-wrap:anywhere]">{card.name}</span>
          </div>
          {card.phones.length === 0 && (
            <p className="mt-1 text-xs text-muted-foreground">Contato sem número de telefone.</p>
          )}
          {card.phones.map((phone) => (
            <div key={phone} className="mt-1.5 flex items-center justify-between gap-3">
              <span className="text-sm">{formatContactPhone(phone)}</span>
              {onOpen && (
                <Button type="button" size="sm" variant="outline" className="h-7 gap-1 px-2 text-xs" onClick={() => onOpen(phone, card.name)}>
                  <MessageCircle className="h-3.5 w-3.5" /> Conversar
                </Button>
              )}
            </div>
          ))}
        </div>
      ))}
    </div>
  );
}
