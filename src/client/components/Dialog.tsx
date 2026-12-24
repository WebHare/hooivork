/* A modal dialog with OK and Cancel, on the browser's own <dialog>. Without onSubmit, it only shows information:
   a Close button and no OK */

import { useEffect, useRef, useState, type ReactNode, type SubmitEvent } from "react";

export function Dialog({ title, okLabel = "OK", cancelLabel = "Cancel", onSubmit, onClose, children }: {
  title: string;
  okLabel?: string;
  cancelLabel?: string;
  /** Called on OK. The dialog closes when it resolves, and shows the error when it throws. Without it, there is no OK */
  onSubmit?: () => Promise<void>;
  onClose: () => void;
  children: ReactNode;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const node = dialog.current!;
    node.showModal();
    return () => node.close();
  }, []);

  async function submit(event: SubmitEvent) {
    event.preventDefault();
    if (!onSubmit)
      return onClose();
    setBusy(true);
    setError("");
    try {
      await onSubmit();
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }

  return (
    <dialog ref={dialog} className="dialog" onCancel={onClose}>
      <form onSubmit={event => void submit(event)}>
        <h2>{title}</h2>
        <div className="dialog__body">{children}</div>
        {error && <div className="error">{error}</div>}
        <div className="dialog__buttons">
          {onSubmit
            ? <>
              <button type="button" onClick={onClose}>{cancelLabel}</button>
              <button type="submit" className="primary" disabled={busy}>{okLabel}</button>
            </>
            : <button type="submit" className="primary">Close</button>}
        </div>
      </form>
    </dialog>
  );
}

export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span className="field__label">{label}</span>
      {children}
    </label>
  );
}
