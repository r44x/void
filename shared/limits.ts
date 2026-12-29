/** Numbers the server and the devices must agree on. */

const DAY = 24 * 60 * 60 * 1000

/** How many of the newest articles a device keeps for offline reading. Saved ones are kept on top of this. */
export const ARTICLE_WINDOW = 500
/** A read article is cleared out this long after it was read. */
export const READ_KEPT_MS = 30 * DAY
/** An article nobody read or saved is cleared out this long after it arrived. */
export const UNREAD_KEPT_MS = 90 * DAY
