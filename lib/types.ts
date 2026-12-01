import type { OrderStatus } from "@/app/generated/prisma/enums";
import type { TelegramSendMessageParams } from "./telegram-relay";

export interface StatusNotificationIdentity {
  provider: "TELEGRAM" | "VK";
  externalUserId: string;
  vkMessagesEnabled?: boolean | null;
}

export interface StatusNotificationOrder {
  id: number;
  status: OrderStatus;
  updatedAt: Date;
  discountPercent?: number;
  cancellationReason?: string | null;
  user: {
    id?: number;
    telegramId: bigint | string | null;
    completedOrdersCount?: number;
    identities?: readonly StatusNotificationIdentity[];
  };
}

export type NotificationResult =
  "sent" | "failed" | "skipped" | "unconfigured" | "denied";

export interface StaffNotificationResult {
  telegram: NotificationResult;
  vk: { peerId: number; result: NotificationResult }[];
}

export type SendMessageParams = Pick<TelegramSendMessageParams, "text"> & {
  chatId: TelegramSendMessageParams["chat_id"];
  replyMarkup?: TelegramSendMessageParams["reply_markup"];
  parseMode?: TelegramSendMessageParams["parse_mode"];
};

export interface TelegramResponse<T = unknown> {
  ok: boolean;
  result?: T;
  description?: string;
  error_code?: number;
}
