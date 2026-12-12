/* The box to type a message for Claude in, with images and other files attached to it: pasted (eg. a screenshot) or
   dropped onto it, or chosen with a file input. The attachments are listed below the text: clicking an image shows it in a popover, the × removes
   an attachment. A draft for a new conversation can also have files that Claude attached to it (kept by the
   backend): listed there too */

import { useId, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type Ref } from "react";
import { imageMimeTypes, maxImageBytes, maxPromptImages, type PromptImage } from "../../shared/images.ts";
import { maxPromptFileBytes, maxPromptFiles, maxPromptFilesBytes, type PromptFile } from "../../shared/files.ts";
import type { DraftFile } from "../../shared/protocol.ts";

export interface Attachment {
  id: string;
  /** The file's name, or "Screenshot 1.png" etc. for a pasted image without one */
  name: string;
  mimeType: string;
  /** The image or file as a data: URL, to show it and to send it */
  url: string;
  /** Sent as an image, which Claude sees right away. Other files are stored for Claude to read */
  image: boolean;
  /** Its size in bytes (not known for an image that came back from a cancelled message) */
  size: number;
}

let nextId = 0;
let nextScreenshot = 0;

/** The attachments as the images to send along with a message */
export function toPromptImages(attachments: Attachment[]): PromptImage[] {
  return attachments.filter(attachment => attachment.image).map(attachment => ({ mimeType: attachment.mimeType, data: attachment.url.slice(attachment.url.indexOf(",") + 1) }));
}

/** The attachments that aren't sent as images, as the files to send along with a message */
export function toPromptFiles(attachments: Attachment[]): PromptFile[] {
  return attachments.filter(attachment => !attachment.image).map(attachment => ({ name: attachment.name, data: attachment.url.slice(attachment.url.indexOf(",") + 1) }));
}

/** Files sent along with a message as attachments again, eg. a cancelled message going back into the message box */
export function fromPromptFiles(files: PromptFile[]): Attachment[] {
  return files.map(file => ({
    id: `attachment${++nextId}`,
    name: file.name,
    mimeType: "",
    url: `data:application/octet-stream;base64,${file.data}`,
    image: false,
    size: Math.floor(file.data.replace(/=+$/, "").length * 3 / 4)
  }));
}

/** Images sent along with a message as attachments again, eg. a cancelled message going back into the message box */
export function fromPromptImages(images: PromptImage[]): Attachment[] {
  return images.map(image => ({
    id: `attachment${++nextId}`,
    name: `Image ${++nextScreenshot}.${image.mimeType.slice(image.mimeType.indexOf("/") + 1)}`,
    mimeType: image.mimeType,
    url: `data:${image.mimeType};base64,${image.data}`,
    image: true,
    size: 0
  }));
}

function readAsDataURL(file: File) {
  return new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(new Error(`Cannot read ${file.name || "the file"}`));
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

/** A message from another conversation attached to the message (see components/InboxBar.tsx): a chip, like a file */
export interface AttachedMessage {
  id: string;
  /** Eg. "Message from Proxy planning" */
  label: string;
  /** Its text, shown as the chip's tooltip */
  title: string;
}

export function PromptInput({ value, onChange, attachments, onAttachmentsChange, files, onRemoveFile, messages, onRemoveMessage, fileInputRef, className, rows, placeholder, required, autoFocus, disabled, onKeyDown, onSelect, textareaRef }: {
  value: string;
  onChange: (value: string) => void;
  attachments: Attachment[];
  /** Gets a function, as files are added after they have been read */
  onAttachmentsChange: (update: (attachments: Attachment[]) => Attachment[]) => void;
  /** The files Claude attached to the draft, which go along with the message */
  files?: DraftFile[];
  onRemoveFile?: (file: DraftFile) => void;
  /** The messages from other conversations attached to it, which go along with the message */
  messages?: AttachedMessage[];
  /** Take a message back: it is a card above the message box again */
  onRemoveMessage?: (message: AttachedMessage) => void;
  /** Give it to have a hidden file input: click() it (eg. from an Attach button) to choose files to attach */
  fileInputRef?: Ref<HTMLInputElement>;
  /** Class of the textarea */
  className?: string;
  rows?: number;
  placeholder?: string;
  /** The text is required, unless there are attachments */
  required?: boolean;
  autoFocus?: boolean;
  /** No typing, and no pasting or dropping files */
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
  const preview = attachments.find(attachment => attachment.id === previewId && attachment.image);

  /** Add the files. An image Claude takes (its type, its size, not too many) is sent as an image, anything else as
      a file, within the limits for those */
  async function addFiles(files: File[], pasted: boolean) {
    const accepted: Array<{ file: File; name: string; image: boolean }> = [];
    const refused: string[] = [];
    let images = attachments.filter(attachment => attachment.image).length;
    let others = attachments.length - images;
    let othersBytes = attachments.reduce((sum, attachment) => sum + (attachment.image ? 0 : attachment.size), 0);
    for (const file of files) {
      if (imageMimeTypes.includes(file.type) && file.size <= maxImageBytes && images < maxPromptImages) {
        //A pasted screenshot is called image.png by the browser
        const unnamed = !file.name || (pasted && /^image\.\w+$/.test(file.name));
        const extension = file.type.split("/")[1]!.replace("jpeg", "jpg");
        accepted.push({ file, name: unnamed ? `Screenshot ${++nextScreenshot}.${extension}` : file.name, image: true });
        ++images;
      } else if (file.size > maxPromptFileBytes)
        refused.push(`${file.name || "This file"} is larger than ${maxPromptFileBytes / 1024 / 1024} MB`);
      else if (others >= maxPromptFiles)
        refused.push(`At most ${maxPromptFiles} files per message`);
      else if (othersBytes + file.size > maxPromptFilesBytes)
        refused.push(`At most ${maxPromptFilesBytes / 1024 / 1024} MB of files per message`);
      else {
        accepted.push({ file, name: file.name || "file", image: false });
        ++others;
        othersBytes += file.size;
      }
    }
    setProblem([...new Set(refused)].join(". "));
    try {
      const added = await Promise.all(accepted.map(async ({ file, name, image }) => ({ id: `attachment${++nextId}`, name, mimeType: file.type, url: await readAsDataURL(file), image, size: file.size })));
      if (added.length)
        onAttachmentsChange(current => [...current, ...added]);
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
      <textarea ref={textareaRef} className={className} rows={rows} value={value} placeholder={placeholder} required={required && !attachments.length && !messages?.length} autoFocus={autoFocus} disabled={disabled}
        onChange={event => onChange(event.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} onSelect={onSelect} />
      {fileInputRef && <input ref={fileInputRef} type="file" multiple hidden disabled={disabled} onChange={event => {
        const chosen = [...event.target.files ?? []];
        event.target.value = ""; //so choosing the same file again adds it again
        if (chosen.length)
          void addFiles(chosen, false);
      }} />}
      {(attachments.length > 0 || Boolean(files?.length) || Boolean(messages?.length)) && <ul className="prompt__attachments">
        {messages?.map(message => <li key={`message:${message.id}`} className="prompt__attachment prompt__message" title={message.title}>
          <span className="prompt__name">📨 {message.label}</span>
          {onRemoveMessage && <button type="button" className="prompt__remove" title="Take it back: it is a card above the message box again" aria-label={`Remove ${message.label}`} onClick={() => onRemoveMessage(message)}>×</button>}
        </li>)}
        {files?.map(file => <li key={`file:${file.name}`} className="prompt__attachment prompt__file" title={`Attached by Claude: ${file.name} (${formatSize(file.size)}). Sending gives the new conversation its path`}>
          <span className="prompt__name">📎 {file.name} <span className="hint">{formatSize(file.size)}</span></span>
          {onRemoveFile && <button type="button" className="prompt__remove" title={`Remove ${file.name}`} aria-label={`Remove ${file.name}`} onClick={() => onRemoveFile(file)}>×</button>}
        </li>)}
        {attachments.map(attachment => <li key={attachment.id} className={`prompt__attachment${attachment.image ? "" : " prompt__file"}`}
          title={attachment.image ? undefined : `${attachment.name} (${formatSize(attachment.size)}). Sending stores a copy with the conversation and gives Claude its path`}>
          {attachment.image
            ? <button type="button" className="prompt__name" title="Show the image" popoverTarget={popoverId} popoverTargetAction="show" onClick={() => setPreviewId(attachment.id)}>
              <img src={attachment.url} alt="" />
              {attachment.name}
            </button>
            : <span className="prompt__name">📎 {attachment.name} <span className="hint">{formatSize(attachment.size)}</span></span>}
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
