/** Numbers the server and the devices must agree on. */

const DAY = 24 * 60 * 60 * 1000

/** The largest file Vision keeps. */
export const MAX_VISION_FILE = 500 * 1024 * 1024
/**
 * A file is sent to the server in pieces of this size. Small enough for any proxy in front of the server:
 * nginx refuses a request body over 1 MB unless told otherwise.
 */
export const UPLOAD_PIECE = 768 * 1024

/** How many of the newest articles a device keeps for offline reading. Saved ones are kept on top of this. */
export const ARTICLE_WINDOW = 500
/** A read article is cleared out this long after it was read. */
export const READ_KEPT_MS = 30 * DAY
/** An article nobody read or saved is cleared out this long after it arrived. */
export const UNREAD_KEPT_MS = 90 * DAY

/**
 * Whether an article is kept whatever its age: it is saved, or it was un-saved so recently
 * that this may have been a slip. Without the second part, un-saving an old article would
 * make it vanish from every device within minutes, with nothing to undo.
 */
export function isHeld(saved: boolean, savedAt: number, now: number): boolean {
  return saved || savedAt > now - READ_KEPT_MS
}
