import { RpcError } from "./rpc";

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

// Fixed names, not Intl: locales disagree on "Sep" and "Sept", and the designs use three letters.
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/** "Just now", "20 minutes ago", "Yesterday", "3 days ago", then "Sep 12". Sentence case, like the designs. */
export function relativeTime(at: number, now = Date.now()): string {
  const ago = Math.max(0, now - at);
  if (ago < MINUTE) return "Just now";
  if (ago < HOUR) {
    const minutes = Math.floor(ago / MINUTE);
    return minutes === 1 ? "1 minute ago" : `${minutes} minutes ago`;
  }
  if (ago < DAY) {
    const hours = Math.floor(ago / HOUR);
    return hours === 1 ? "1 hour ago" : `${hours} hours ago`;
  }
  const days = Math.floor(ago / DAY);
  if (days === 1) return "Yesterday";
  if (days < 7) return `${days} days ago`;
  return shortDate(at);
}

/** "Sep 12": month then day, no year. */
export function shortDate(at: number): string {
  const date = new Date(at);
  return `${MONTHS[date.getMonth()]} ${date.getDate()}`;
}

/** relativeTime for use mid-sentence: "yesterday", "20 minutes ago", but "Sep 12" keeps its capital. */
export function inSentence(at: number, now = Date.now()): string {
  const text = relativeTime(at, now);
  return MONTHS.some((month) => text.startsWith(month)) ? text : `${text.charAt(0).toLowerCase()}${text.slice(1)}`;
}

/** "Edited yesterday", "Edited Sep 12". */
export function edited(at: number, now = Date.now()): string {
  return `Edited ${inSentence(at, now)}`;
}

/** "Now" for anyone active in the last few minutes, otherwise relative. */
export function lastSeen(at: number, now = Date.now()): string {
  if (now - at < 5 * MINUTE) return "Now";
  return relativeTime(at, now);
}

/** "expires in 5 days", "expires today", "expired". */
export function expiresIn(at: number, now = Date.now()): string {
  const left = at - now;
  if (left <= 0) return "expired";
  // Nearest day, not whole days left: a 7 day link opened a minute after it was sent should still say 7.
  const days = Math.round(left / DAY);
  if (days >= 1) return days === 1 ? "expires in 1 day" : `expires in ${days} days`;
  return "expires today";
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** Human error text from a Convex function error ("invalid" and role errors are written for people). */
export function errorMessage(error: unknown): string {
  if (error instanceof RpcError) {
    if (error.status === 401 || error.code === "forbidden") return "Your session has ended. Sign in again.";
    return error.message || "Something went wrong. Try again.";
  }
  const data = (error as { data?: { message?: string; code?: string } } | undefined)?.data;
  if (data?.message) return data.message;
  if (data?.code === "forbidden") return "Your session has ended. Sign in again.";
  return "Something went wrong. Try again.";
}
