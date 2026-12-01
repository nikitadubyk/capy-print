import { z } from "zod";

const chat = z.object({ id: z.int() });

const message = z.object({
  chat,
  text: z.string().optional(),
});

const callbackQuery = z.object({
  id: z.string().min(1),
  data: z.string().optional(),
  message: z.object({ chat }).optional(),
});

export const telegramUpdateSchema = z.object({
  message: message.optional(),
  callback_query: callbackQuery.optional(),
});

export type TelegramMessage = z.infer<typeof message>;
export type TelegramCallbackQuery = z.infer<typeof callbackQuery>;
