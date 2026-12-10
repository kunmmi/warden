/** The exact phrase the owner must type to turn live trading ON (settings UI + API both check it). */
export const LIVE_CONFIRM_PHRASE = "I understand real funds will move";

export const isLiveConfirm = (v: unknown): boolean => typeof v === "string" && v.trim() === LIVE_CONFIRM_PHRASE;
