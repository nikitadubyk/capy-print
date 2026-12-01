import { z } from "zod";

// Bot API bounds the UTF-8 input to 32 KiB before parsing markup.
const TELEGRAM_TEXT_MAX_BYTES = 32 * 1024;

const buttonSchema = z.strictObject({
  text: z.string().min(1).max(256),
  callback_data: z
    .string()
    .min(1)
    .refine((value) => Buffer.byteLength(value, "utf8") <= 64)
    .optional(),
  url: z.url().optional(),
  web_app: z.strictObject({ url: z.url() }).optional(),
});

export const telegramRelayRequestSchema = z.discriminatedUnion("method", [
  z.strictObject({
    method: z.literal("sendMessage"),
    params: z.strictObject({
      chat_id: z.union([
        z
          .number()
          .int()
          .safe()
          .refine((value) => value !== 0),
        z
          .string()
          .regex(/^(?:-?[1-9]\d*|@[A-Za-z0-9_]+)$/)
          .max(128),
      ]),
      text: z
        .string()
        .min(1)
        .refine(
          (value) => Buffer.byteLength(value, "utf8") <= TELEGRAM_TEXT_MAX_BYTES
        ),
      parse_mode: z.enum(["HTML", "Markdown", "MarkdownV2"]).optional(),
      reply_markup: z
        .strictObject({
          inline_keyboard: z
            .array(z.array(buttonSchema).max(8))
            .max(100)
            .optional(),
        })
        .optional(),
    }),
  }),
  z.strictObject({
    method: z.literal("answerCallbackQuery"),
    params: z.strictObject({
      callback_query_id: z.string().min(1).max(256),
    }),
  }),
]);

export type TelegramRelayRequest = z.infer<typeof telegramRelayRequestSchema>;

export type TelegramSendMessageParams = Extract<
  TelegramRelayRequest,
  { method: "sendMessage" }
>["params"];
