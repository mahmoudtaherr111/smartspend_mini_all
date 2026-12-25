/**
 * The version of a person's records: it moves with every change of them, whoever made it (the app, WhatsApp, a bank
 * message, the assistant). It is part of the keys their statistics are cached under, and the app keeps the one its screen
 * was loaded at, so coming back to the app asks for the records again only when it moved.
 */
import { CacheKeys } from "./cache-keys";
import { cacheGet } from "./redis-client";

export async function ledgerVersion(userType: string, userId: number | string): Promise<number> {
  return parseInt((await cacheGet(CacheKeys.cacheGen(userType, userId))) ?? "", 10) || 0;
}
