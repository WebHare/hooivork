/* The box to type a message for Claude in, with images attached to it: pasted (eg. a screenshot) or dropped onto it.
   The attachments are listed below the text: clicking one shows the image in a popover, its × removes it. A draft
   for a new conversation can also have files that Claude attached to it (kept by the backend): listed there too */

import { useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type Ref } from "react";
import { imageMimeTypes, maxImageBytes, maxPromptImages, type PromptImage } from "../../shared/images.ts";
import type { DraftFile } from "../../shared/protocol.ts";

export interface Attachment {
  id: string;
  /** The file's name, or "Screenshot 1.png" etc. for a pasted image without one */
  name: string;
  mimeType: string;
  /** The image as a data: URL, to show it and to send it */
  url: string;
}

let nextId = 0;
let nextScreenshot = 0;

/** The attachments as the images to send along with a message */
export function toPromptImages(attachments: Attachment[]): PromptImage[] {
  return attachments.map(attachment => ({ mimeType: attachment.mimeType, data: attachment.url.slice(attachment.url.indexOf(",") + 1) }));
}

/** Images sent along with a message as attachments again, eg. a cancelled message going back into the message box */
export function fromPromptImages(images: PromptImage[]): Attachment[] {
  return images.map(image => ({
    id: `attachment${++nextId}`,
    name: `Image ${++nextScreenshot}.${image.mimeType.slice(image.mimeType.indexOf("/") + 1)}`,
    mimeType: image.mimeType,
    url: `data:${image.mimeType};base64,${image.data}`
  }));
}

function readAsDataURL(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`Cannot read ${file.name || "the image"}`));
    reader.readAsDataURL(file);
  });
}

/** A size in a few characters: "512 B", "12 KB", "3.4 MB" */
function formatSize(bytes: number) {
  if (bytes < 1024)
    return `${bytes} B`;
  if (bytes < 1024 * 1024)
    return `${Math.round(bytes / 1024)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
}

export function PromptInput({ value, onChange, attachments, onAttachmentsChange, files, onRemoveFile, className, rows, placeholder, required, autoFocus, disabled, onKeyDown, onSelect, textareaRef }: {
  value: string;
  onChange: (value: string) => void;
  attachments: Attachment[];
  /** Gets a function, as images are added after they have been read */
  onAttachmentsChange: (update: (attachments: Attachment[]) => Attachment[]) => void;
  /** The files Claude attached to the draft, which go along with the message */
  files?: DraftFile[];
  onRemoveFile?: (file: DraftFile) => void;
  /** Class of the textarea */
  className?: string;
  rows?: number;
  placeholder?: string;
  /** The text is required, unless there are attachments */
  required?: boolean;
  autoFocus?: boolean;
  /** No typing, and no pasting or dropping images */
  disabled?: boolean;
  onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void;
  /** The selection or cursor position changed */
  onSelect?: () => void;
  textareaRef?: Ref<HTMLTextAreaElement>;
}) {
  const [problem, setProblem] = useState("");
  const [dragging, setDragging] = useState(false);
  const [previewId, setPreviewId] = useState("");
  const popover = useRef<HTMLDivElement>(null);
  const popoverId = useId();
  const preview = attachments.find(attachment => attachment.id === previewId);

  /** Add the image files, refusing what Claude can't take */
  async function addFiles(files: File[], pasted: boolean) {
    const accepted: Array<{ file: File; name: string }> = [];
    const refused: string[] = [];
    for (const file of files) {
      if (!imageMimeTypes.includes(file.type))
        refused.push(`${file.name || "This file"} is not a PNG, JPEG, GIF or WebP image`);
      else if (file.size > maxImageBytes)
        refused.push(`${file.name || "This image"} is larger than ${maxImageBytes / 1024 / 1024} MB`);
      else if (attachments.length + accepted.length >= maxPromptImages)
        refused.push(`At most ${maxPromptImages} images per message`);
      else {
        //A pasted screenshot is called image.png by the browser
        const unnamed = !file.name || (pasted && /^image\.\w+$/.test(file.name));
        const extension = file.type.split("/")[1]!.replace("jpeg", "jpg");
        accepted.push({ file, name: unnamed ? `Screenshot ${++nextScreenshot}.${extension}` : file.name });
      }
    }
    setProblem([...new Set(refused)].join(". "));
    try {
      const added = await Promise.all(accepted.map(async ({ file, name }) => ({ id: `attachment${++nextId}`, name, mimeType: file.type, url: await readAsDataURL(file) })));
      if (added.length)
        onAttachmentsChange(current => [...current, ...added].slice(0, maxPromptImages));
    } catch (e) {
      setProblem((e as Error).message);
    }
  }

  function onPaste(event: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...event.clipboardData.files];
    if (!files.length)
      return; //text: paste it as usual
    event.preventDefault();
    void addFiles(files, true);
  }

  function onDragOver(event: DragEvent) {
    if (disabled || !event.dataTransfer.types.includes("Files"))
      return;
    event.preventDefault();
    event.dataTransfer.dropEffect = "copy";
    setDragging(true);
  }

  function onDragLeave(event: DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
      setDragging(false);
  }

  function onDrop(event: DragEvent) {
    setDragging(false);
    if (disabled || !event.dataTransfer.files.length)
      return;
    event.preventDefault();
    void addFiles([...event.dataTransfer.files], false);
  }

  function remove(attachment: Attachment) {
    if (attachment.id === previewId)
      popover.current?.hidePopover();
    setProblem("");
    onAttachmentsChange(current => current.filter(other => other.id !== attachment.id));
  }

  return (
    <div className={`prompt${dragging ? " prompt--dragging" : ""}`} onDragOver={onDragOver} onDragLeave={onDragLeave} onDrop={onDrop}>
      <textarea ref={textareaRef} className={className} rows={rows} value={value} placeholder={placeholder} required={required && !attachments.length} autoFocus={autoFocus} disabled={disabled}
        onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} onSelect={onSelect} />
      {(attachments.length > 0 || Boolean(files?.length)) && <ul className="prompt__attachments">
        {files?.map(file => <li key={`file:${file.name}`} className="prompt__attachment prompt__file" title={`Attached by Claude: ${file.name} (${formatSize(file.size)}). Sending gives the new conversation its path`}>
          <span className="prompt__name">📎 {file.name} <span className="hint">{formatSize(file.size)}</span></span>
          {onRemoveFile && <button type="button" className="prompt__remove" title={`Remove ${file.name}`} aria-label={`Remove ${file.name}`} onClick={() => onRemoveFile(file)}>×</button>}
        </li>)}
        {attachments.map(attachment => <li key={attachment.id} className="prompt__attachment">
          <button type="button" className="prompt__name" title="Show the image" popoverTarget={popoverId} popoverTargetAction="show" onClick={() => setPreviewId(attachment.id)}>
            <img src={attachment.url} alt="" />
            {attachment.name}
          </button>
          <button type="button" className="prompt__remove" title={`Remove ${attachment.name}`} aria-label={`Remove ${attachment.name}`} onClick={() => remove(attachment)}>×</button>
        </li>)}
      </ul>}
      {problem && <div className="error prompt__problem" onClick={() => setProblem("")}>{problem}</div>}
      <div ref={popover} id={popoverId} className="prompt__preview" popover="auto" onClick={() => popover.current?.hidePopover()}>
        {preview && <figure>
          <img src={preview.url} alt={preview.name} />
          <figcaption>{preview.name}</figcaption>
        </figure>}
      </div>
    </div>
  );
}
