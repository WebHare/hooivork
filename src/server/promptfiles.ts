/* The files the user sends along with a message, other than the images Claude takes as images (see "Files in a
   message" in doc/conversations.md). The backend stores them in the conversation's folder with files
   (conversations/<conversation id>.files/, also where the files of the draft it was started from are) and gives
   Claude their paths: that folder is one of the conversation's additional directories, so Claude can read them */

import { mkdir, readdir, readFile, rm, rmdir, writeFile } from "node:fs/promises";
import * as path from "node:path";
import { getConversationFilesDir } from "./config.ts";
import { maxPromptFileBytes, maxPromptFiles, maxPromptFilesBytes, type PromptFile, type SentFile } from "../shared/files.ts";

export interface CheckedFile {
  name: string;
  bytes: Buffer;
}

/** The name a file gets in the conversation's folder: only the last part of what the browser sent, without control
    characters, and never empty, "." or ".." */
export function safeFileName(name: unknown): string {
  // eslint-disable-next-line no-control-regex
  let safe = (typeof name === "string" ? name : "").replace(/\\/g, "/").split("/").pop()!.replace(/[\x00-\x1f\x7f]/g, "").trim();
  if (safe.length > 200) { //keep the extension
    const ext = path.extname(safe).slice(0, 20);
    safe = safe.slice(0, 200 - ext.length) + ext;
  }
  return safe && safe !== "." && safe !== ".." ? safe : "file";
}

/** Check the files sent along with a message (from the browser, so anything can be in there) */
export function checkPromptFiles(files: unknown): CheckedFile[] {
  if (files === undefined)
    return [];
  if (!Array.isArray(files))
    throw new Error("Invalid files");
  if (files.length > maxPromptFiles)
    throw new Error(`At most ${maxPromptFiles} files per message`);
  let total = 0;
  return files.map((file: unknown) => {
    const data = (file as { data?: unknown } | null)?.data;
    if (typeof data !== "string" || !/^[A-Za-z0-9+/]*={0,2}$/.test(data))
      throw new Error("Invalid file data");
    const name = safeFileName((file as { name?: unknown }).name);
    const bytes = Buffer.from(data, "base64");
    if (bytes.length > maxPromptFileBytes)
      throw new Error(`${name} is larger than ${maxPromptFileBytes / 1024 / 1024} MB`);
    total += bytes.length;
    if (total > maxPromptFilesBytes)
      throw new Error(`The files are larger than ${maxPromptFilesBytes / 1024 / 1024} MB together`);
    return { name, bytes };
  });
}

/** "notes.txt", then "notes (2).txt": a name that isn't in `taken` (lower case, as a Mac's file system ignores case) */
function freeName(name: string, taken: Set<string>) {
  const ext = path.extname(name);
  const base = name.slice(0, name.length - ext.length);
  let free = name;
  for (let n = 2; taken.has(free.toLowerCase()); ++n)
    free = `${base} (${n})${ext}`;
  return free;
}

/** Store the checked files in the conversation's folder with files. A file never replaces one that is there: it
    gets " (2)" etc. before its extension. Nothing of these is left behind if one fails */
export async function savePromptFiles(workspaceId: string, convId: string, files: CheckedFile[]): Promise<SentFile[]> {
  if (!files.length)
    return [];
  const dir = getConversationFilesDir(workspaceId, convId);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const taken = new Set((await readdir(dir)).map(name => name.toLowerCase()));
  const saved: SentFile[] = [];
  try {
    for (const file of files) {
      for (; ;) {
        const name = freeName(file.name, taken);
        taken.add(name.toLowerCase());
        try {
          await writeFile(path.join(dir, name), file.bytes, { flag: "wx", mode: 0o600 });
          saved.push({ name, path: path.join(dir, name), size: file.bytes.length });
          break;
        } catch (e) {
          if ((e as NodeJS.ErrnoException).code !== "EEXIST") //another message just stored one with this name
            throw e;
        }
      }
    }
    return saved;
  } catch (e) {
    await removeSentFiles(saved);
    throw e;
  }
}

/** Delete files that were stored for a message that doesn't reach Claude after all, and their folder if that leaves
    it empty */
export async function removeSentFiles(files: SentFile[]) {
  for (const file of files)
    await rm(file.path, { force: true });
  if (files.length)
    await rmdir(path.dirname(files[0].path)).catch(() => undefined); //not empty: other files of the conversation
}

/** Take the stored files of a cancelled message back: their contents, to put them in the message box again. The
    stored copies are deleted. A file that is gone is left out */
export async function takeBackSentFiles(files: SentFile[]): Promise<PromptFile[]> {
  const back: PromptFile[] = [];
  for (const file of files) {
    const bytes = await readFile(file.path).catch(() => null);
    if (bytes)
      back.push({ name: file.name, data: bytes.toString("base64") });
  }
  await removeSentFiles(files);
  return back;
}

/** The paragraph that tells Claude about the files that come with a message */
export function describeSentFiles(paths: string[], withImages = false) {
  return [
    `Files handed over with this message (copies that Hooivork keeps with this conversation${withImages ? "; the images among them are attached too" : ""}):`,
    ...paths.map(file => `- ${file}`)
  ].join("\n");
}

/** The text of a message with the paragraph about its files below it */
export function withSentFiles(text: string, files: SentFile[]) {
  if (!files.length)
    return text;
  const described = describeSentFiles(files.map(file => file.path));
  return text.trim() ? `${text}\n\n${described}` : described;
}
