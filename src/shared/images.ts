/* The images Claude accepts, for both the browser (pasting or dropping images into the message box) and the backend
   (checking them, and show_image). These are the limits of the Claude API */

/** The media types the Claude API accepts for images */
export const imageMimeTypes = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** The API refuses larger images */
export const maxImageBytes = 5 * 1024 * 1024;

/** At most this many images per message (which also keeps the request to the backend within its size limit) */
export const maxPromptImages = 10;

/** An image sent along with a message: the file's bytes as base64 */
export interface PromptImage {
  mimeType: string;
  data: string;
}
