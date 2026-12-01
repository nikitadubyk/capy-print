import { TELEGRAM_API } from "./url";

export const TELEGRAM_RELAY_MAX_BYTES = 64 * 1024;
export const TELEGRAM_RELAY_TIMEOUT = TELEGRAM_API.TIMEOUT + 10_000;

export const getTelegramBotToken = () =>
  process.env.TELEGRAM_BOT_TOKEN?.trim() || null;

export const getTelegramRelayUrl = () =>
  process.env.TELEGRAM_RELAY_URL?.trim() || null;

export const getTelegramRelaySecret = () => {
  const secret = process.env.TELEGRAM_RELAY_SECRET?.trim();
  return secret && secret.length >= 32 ? secret : null;
};

export const getTelegramDeliveryConfig = () => {
  const relayUrl = getTelegramRelayUrl();
  if (!relayUrl) {
    const token = getTelegramBotToken();
    return token ? { mode: "direct" as const, token } : null;
  }

  const url = URL.parse(relayUrl);
  const secret = getTelegramRelaySecret();
  if (
    !url ||
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !secret
  )
    return null;
  return { mode: "relay" as const, url: url.href, secret };
};
