import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import { Dialog, DialogField, inputClass } from "../../tasks-ui/Dialog";
import { primaryButton, secondaryButton } from "../tasks/controls";

// Crea o rinomina una cartella nativa del Drive (4 dic 2026): un campo solo,
// il nome. Gli errori del livello dati in parole: `invalid: name_taken` (già
// fra le sorelle, senza maiuscole), `invalid: name` (vuoto o oltre 255),
// `forbidden`; il resto «Couldn't do that».

export const FOLDER_NAME_MAX = 255;

export function DriveFolderDialog({
  title,
  submitLabel,
  initialName = "",
  onSubmit,
  onClose,
}: {
  title: string;
  submitLabel: string;
  initialName?: string;
  /** Crea o rinomina; rifiuta con l'errore del livello dati. */
  onSubmit: (name: string) => Promise<unknown>;
  onClose: () => void;
}) {
  const { t } = useTranslation();
  const id = useId();
  const errorId = useId();
  const [name, setName] = useState(initialName);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    const clean = name.trim();
    if (clean.length === 0 || clean.length > FOLDER_NAME_MAX) {
      setError(t("drive.folders.nameInvalid"));
      return;
    }
    setPending(true);
    setError(null);
    try {
      await onSubmit(clean);
      onClose();
    } catch (e) {
      const message = e instanceof Error ? e.message : "";
      setError(
        message === "invalid: name_taken"
          ? t("drive.folders.nameTaken", { name: clean })
          : message === "invalid: name"
            ? t("drive.folders.nameInvalid")
            : message === "invalid: too_deep"
              ? t("drive.folders.tooDeep")
              : message === "forbidden"
              ? t("drive.folders.forbidden")
              : t("drive.folders.failed"),
      );
    } finally {
      setPending(false);
    }
  }

  return (
    <Dialog
      title={title}
      onClose={onClose}
      width={440}
      footer={(dismiss) => (
        <>
          <button type="button" className={secondaryButton} onClick={dismiss}>
            {t("drive.folders.cancel")}
          </button>
          <button type="submit" form={id} className={primaryButton} disabled={pending}>
            {submitLabel}
          </button>
        </>
      )}
    >
      <form
        id={id}
        noValidate
        className="flex flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          void submit();
        }}
      >
        <DialogField label={t("drive.folders.nameLabel")} htmlFor={`${id}-name`}>
          <input
            id={`${id}-name`}
            data-autofocus
            value={name}
            maxLength={FOLDER_NAME_MAX}
            onChange={(e) => {
              setName(e.target.value);
              setError(null);
            }}
            aria-invalid={error ? true : undefined}
            aria-describedby={error ? errorId : undefined}
            className={`${inputClass} ${error ? "border-critical" : ""}`}
          />
          {error && (
            <span id={errorId} role="alert" className="text-xs text-critical">
              {error}
            </span>
          )}
        </DialogField>
      </form>
    </Dialog>
  );
}
