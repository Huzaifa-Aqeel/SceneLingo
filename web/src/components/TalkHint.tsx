import { Lightbulb } from "lucide-react";
import { Button } from "@/components/ui/button";
import type { Hint } from "@/lib/talk";

// One quiet button. Each press shows one more hint, from the gentlest to the strongest, and never the answer itself.
export function TalkHint({ hints, shown, onMore }: { hints: Hint[]; shown: number; onMore: () => void }) {
  if (hints.length === 0) return null;
  return (
    <div className="space-y-2">
      {shown > 0 && (
        <ul aria-live="polite" className="mx-auto max-w-md space-y-1 rounded-xl bg-secondary/60 px-4 py-3 text-left text-sm">
          {hints.slice(0, shown).map((h) => (
            <li key={h.label}><span className="mr-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{h.label}</span>{h.text}</li>
          ))}
        </ul>
      )}
      {shown < hints.length && (
        <Button type="button" variant="ghost" size="sm" onClick={onMore} className="text-muted-foreground">
          <Lightbulb className="size-4" aria-hidden /> {shown === 0 ? "Need a hint?" : "Another hint"}
        </Button>
      )}
    </div>
  );
}
