import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { shortWeek } from "../tasks/pickers";
import { RowHead, WeekCell, type GridRow } from "./PeopleGrid";

/**
 * La Planning nel formato compatto (tappa 3, piano punto A): una settimana
 * alla volta. In testa le settimane come pillole che scorrono di lato dentro
 * il loro riquadro (`data-scroll-x`); sotto, le persone una sotto l'altra,
 * ognuna con il carico e le task di quella settimana (la stessa cella della
 * griglia, fuori dalla griglia). Si pianifica dal «⋯» delle carte («Plan
 * for…»), mai trascinando; la vasca «To plan» la apre la pagina.
 */
export function CompactPlanning({
  rows,
  week,
  weeks,
  onWeek,
  max,
  projectView,
}: {
  rows: GridRow[];
  /** La settimana in vista. */
  week: string;
  /** Le settimane che si possono scegliere (quelle del menu «Plan»). */
  weeks: string[];
  onWeek: (week: string) => void;
  max: number;
  projectView: boolean;
}) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const current = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    current.current?.scrollIntoView?.({ inline: "nearest", block: "nearest" });
  }, [week]);
  return (
    <div data-compact-planning="" className="flex flex-col">
      <nav
        aria-label={t("planning.weekPicker")}
        data-scroll-x=""
        className="flex shrink-0 gap-1 overflow-x-auto border-b border-rule px-4 py-1"
      >
        {weeks.map((w) => (
          <button
            key={w}
            ref={w === week ? current : undefined}
            type="button"
            aria-current={w === week ? "true" : undefined}
            onClick={() => onWeek(w)}
            className="num inline-flex h-11 shrink-0 items-center rounded-full px-4 text-sm font-medium text-ink-muted aria-[current=true]:bg-ink/10 aria-[current=true]:text-ink"
          >
            {shortWeek(w)}
          </button>
        ))}
      </nav>
      {rows.map((row, i) => (
        <section
          key={row.person.id}
          data-person={row.person.id}
          aria-label={row.person.name}
          className="flex flex-col border-b border-rule px-3 pb-2"
        >
          <RowHead row={row} projectView={projectView} standalone />
          <WeekCell
            row={row}
            rowIndex={i}
            week={week}
            colIndex={0}
            max={max}
            expanded={expanded.has(row.person.id)}
            onExpand={() =>
              setExpanded((s) => {
                const next = new Set(s);
                if (next.has(row.person.id)) next.delete(row.person.id);
                else next.add(row.person.id);
                return next;
              })
            }
            standalone
          />
        </section>
      ))}
    </div>
  );
}
