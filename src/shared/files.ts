/* The files you can send along with a message, besides images (see images.ts): for both the browser (pasting or
   dropping files into the message box) and the backend (checking and storing them, see server/promptfiles.ts).
   Claude doesn't get their contents but the paths of the copies the backend keeps with the conversation */

/** At most this many files per message, this large each and in total (which also keeps the request to the backend
    within its size limit) */
export const maxPromptFiles = 20;
export const maxPromptFileBytes = 10 * 1024 * 1024;
export const maxPromptFilesBytes = 25 * 1024 * 1024;

/** A file sent along with a message: its name and its bytes as base64 */
export interface PromptFile {
  name: string;
  data: string;
}

/** A file of a message as the backend stored it for the conversation */
export interface SentFile {
  /** Its name in the conversation's folder with files */
  name: string;
  path: string;
  /** Its size in bytes */
  size: number;
}
