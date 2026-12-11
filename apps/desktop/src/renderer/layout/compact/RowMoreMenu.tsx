import { MenuButton } from "../../pages/tasks/controls";
import { MenuGroup, RadioItem, itemClass } from "../../tasks-ui/Menu";
import { MoreIcon } from "../icons";

/** Una voce del «⋯»: un'azione, o una scelta fra posti (la attuale segnata). */
export type RowMenuItem =
  | { kind: "action"; id: string; label: string; onSelect: () => void }
  | { kind: "choice"; id: string; label: string; checked: boolean; onSelect: () => void };

export type RowMenuGroup = { label?: string; items: RowMenuItem[] };

/**
 * Il «⋯» di una riga nel formato compatto (design, regole 2 e 3): dove sul
 * Mac si trascina o un'azione compare al passaggio del mouse, qui c'è un
 * menu da un bottone da 44 px. Il menu sta in un portal (le righe stanno in
 * contenitori che scorrono), e un tocco sul bottone o nel menu non arriva
 * alla riga, che di solito apre il dettaglio.
 */
export function RowMoreMenu({ label, groups }: { label: string; groups: RowMenuGroup[] }) {
  return (
    // Ferma solo la propagazione verso la riga: il bottone dentro è il controllo.
    <span className="inline-flex shrink-0" onClick={(e) => e.stopPropagation()}>
      <MenuButton
        label={<MoreIcon />}
        ariaLabel={label}
        menuLabel={label}
        align="right"
        portal
        className="grid size-11 place-items-center rounded-md text-ink-muted outline-none focus-visible:ring-2 focus-visible:ring-focus active:bg-ink/8"
      >
        {(close) =>
          groups.map((group, i) => (
            <MenuGroup key={group.label ?? i} label={group.label}>
              {group.items.map((item) =>
                item.kind === "choice" ? (
                  <RadioItem
                    key={item.id}
                    checked={item.checked}
                    onSelect={() => {
                      close();
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </RadioItem>
                ) : (
                  <button
                    key={item.id}
                    type="button"
                    role="menuitem"
                    tabIndex={-1}
                    className={itemClass}
                    onClick={() => {
                      close();
                      item.onSelect();
                    }}
                  >
                    {item.label}
                  </button>
                ),
              )}
            </MenuGroup>
          ))
        }
      </MenuButton>
    </span>
  );
}
