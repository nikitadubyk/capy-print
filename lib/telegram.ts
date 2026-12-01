import { createHash, timingSafeEqual } from "node:crypto";
import axios from "axios";
import { TELEGRAM_API } from "@/config/url";
import {
  getTelegramDeliveryConfig,
  TELEGRAM_RELAY_MAX_BYTES,
  TELEGRAM_RELAY_TIMEOUT,
} from "@/config/telegram-server";
import {
  notificationTransportCodes,
  telegramFailureReasons,
} from "@/config/notifications";
import type { SendMessageParams, TelegramResponse } from "./types";
import type { TelegramRelayRequest } from "./telegram-relay";

export const matchesTelegramSecret = (
  provided: string | null,
  expected: string
) =>
  timingSafeEqual(
    createHash("sha256")
      .update(provided ?? "")
      .digest(),
    createHash("sha256").update(expected).digest()
  );

const getApiErrorDetails = (data: TelegramResponse | undefined) => ({
  apiErrorCode: typeof data?.error_code === "number" ? data.error_code : null,
  reason:
    typeof data?.description === "string"
      ? (telegramFailureReasons.find(({ pattern }) =>
          pattern.test(data.description!)
        )?.reason ?? "api_error")
      : "unknown",
});

const deliverTelegramRequest = async (
  request: TelegramRelayRequest,
  config: ReturnType<typeof getTelegramDeliveryConfig>
) => {
  if (!config) {
    console.error("Ошибка при отправке в Telegram:", { code: "config" });
    return false;
  }
  try {
    const relay = config.mode === "relay";
    const { data } = await axios.post<TelegramResponse>(
      relay
        ? config.url
        : `${TELEGRAM_API.BASE_URL}/bot${config.token}/${request.method}`,
      relay ? request : request.params,
      {
        timeout: relay ? TELEGRAM_RELAY_TIMEOUT : TELEGRAM_API.TIMEOUT,
        maxRedirects: 0,
        maxBodyLength: TELEGRAM_RELAY_MAX_BYTES,
        maxContentLength: TELEGRAM_RELAY_MAX_BYTES,
        ...(relay && {
          headers: { Authorization: `Bearer ${config.secret}` },
        }),
      }
    );
    if (data?.ok !== true) {
      console.error(
        "Ошибка отправки Telegram сообщения:",
        getApiErrorDetails(data)
      );
      return false;
    }
    return true;
  } catch (error) {
    const transportError = axios.isAxiosError<TelegramResponse>(error)
      ? error
      : null;
    console.error("Ошибка при отправке в Telegram:", {
      status: transportError?.response?.status ?? null,
      code:
        transportError?.code &&
        notificationTransportCodes.has(transportError.code)
          ? transportError.code
          : "unknown",
      ...getApiErrorDetails(transportError?.response?.data),
    });
    return false;
  }
};

// The receiver always uses this path, even if it also has an outbound relay URL.
export const sendTelegramRequestDirect = (
  request: TelegramRelayRequest,
  token: string
) => deliverTelegramRequest(request, { mode: "direct", token });

export const sendTelegramMessage = (
  { text, chatId, replyMarkup, parseMode = "HTML" }: SendMessageParams,
  config = getTelegramDeliveryConfig()
) => {
  if (chatId == null || !String(chatId).trim()) return Promise.resolve(false);
  return deliverTelegramRequest(
    {
      method: "sendMessage",
      params: {
        text,
        chat_id: chatId,
        parse_mode: parseMode,
        ...(replyMarkup && { reply_markup: replyMarkup }),
      },
    },
    config
  );
};

export const answerTelegramCallbackQuery = (callbackQueryId: string) =>
  deliverTelegramRequest(
    {
      method: "answerCallbackQuery",
      params: { callback_query_id: callbackQueryId },
    },
    getTelegramDeliveryConfig()
  );
