import { type NextRequest, NextResponse } from "next/server";

import {
  getTelegramRelaySecret,
  getTelegramRelayUrl,
} from "@/config/telegram-server";
import {
  answerTelegramCallbackQuery,
  matchesTelegramSecret,
  sendTelegramMessage,
} from "@/lib/telegram";

import { MAIN_MENU_KEYBOARD, BACK_KEYBOARD } from "./config";
import {
  telegramUpdateSchema,
  type TelegramMessage,
  type TelegramCallbackQuery,
} from "./types";

const handleStartCommand = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    parseMode: "Markdown",
    replyMarkup: MAIN_MENU_KEYBOARD,
    text: `🐹 Привет! Мы — капибары *Capy Print* и уже греем принтер 🔥🖨\n\nТы можешь отправить файлы на печать онлайн и забрать готовый заказ в нашем копицентре в Горловке.\n\nВыбери, что тебя интересует:`,
  });

const handleHoursCallback = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    parseMode: "Markdown",
    replyMarkup: BACK_KEYBOARD,
    text: `🕐 *Режим работы*\n
    📅 Вт–Пт: 8:00 – 13:30
    📅 Сб–Вс: 8:00 – 12:00
    ❌ Понедельник: выходной\n
    Заказ через приложение принимается круглосуточно 🌙
    Исполнение — в рабочие часы.`,
  });

const handleAddressCallback = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    parseMode: "Markdown",
    replyMarkup: BACK_KEYBOARD,
    text: `📍 *Как нас найти*\n
    🏢 г. Горловка, ул. Изотова 7\n_(Центральный рынок)_\n
    🚶 Ориентир — торгорвый дом Донбасс (Стройленд), мы рядом.\n
    🗺 [Открыть в картах](https://maps.google.com/?q=Горловка+Изотова+7)`,
  });

const handleContactsCallback = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    parseMode: "Markdown",
    replyMarkup: BACK_KEYBOARD,
    text: `📞 *Контакты*\n
      💬 Написать нам:\n
      📘 [ВКонтакте](https://vk.com/kopibara24)
      📘 [Telegram](https://t.me/fotomail24)`,
  });

const handleFaqCallback = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    parseMode: "Markdown",
    replyMarkup: BACK_KEYBOARD,
    text: `❓ *Частые вопросы*\n
      *Какие форматы файлов поддерживаются?*
      PDF, JPG, PNG, DOCX и XLSX. Если файл нестандартный — попробуй сохранить его в PDF.\n
      *Можно ли печатать в цвете?*
      Да, цветная и черно-белая печать доступны при оформлении заказа.\n
      *Сколько времени занимает печать?*
      Обычно от 5 до 15 минут, в зависимости от количества страниц и загруженности нашей точки.\n
      *Как происходит оплата?*
      Оплата производится при получении заказа.\n
      *Где можно забрать заказ?*
      г. Горловка, ул. Изотова 7 (Центральный рынок).\n
      *Какой график работы?*
      Вт–Пт: 8:00 – 13:30
      Сб–Вс: 8:00 – 12:00
      Понедельник — выходной.`,
  });

const handleMainMenuCallback = (chatId: number) =>
  sendTelegramMessage({
    chatId,
    replyMarkup: MAIN_MENU_KEYBOARD,
    text: `🐹 Главное меню — выбери, что тебя интересует:`,
  });

const processMessage = async (message: TelegramMessage) => {
  const chatId = message.chat.id;
  const text = message.text?.trim();

  if (!text) return;

  const command = text.split(" ")[0].split("@")[0];

  switch (command) {
    case "/start":
      await handleStartCommand(chatId);
      break;

    default:
      if (!text.startsWith("/")) {
        await handleStartCommand(chatId);
      } else {
        await sendTelegramMessage({
          chatId,
          text: "Используй кнопки меню 👇",
          replyMarkup: MAIN_MENU_KEYBOARD,
        });
      }
      break;
  }
};

const processCallbackQuery = async (callbackQuery: TelegramCallbackQuery) => {
  const chatId = callbackQuery.message?.chat.id;
  if (!chatId) return;

  await answerTelegramCallbackQuery(callbackQuery.id);

  switch (callbackQuery.data) {
    case "hours":
      await handleHoursCallback(chatId);
      break;
    case "address":
      await handleAddressCallback(chatId);
      break;
    case "contacts":
      await handleContactsCallback(chatId);
      break;
    case "faq":
      await handleFaqCallback(chatId);
      break;
    case "main_menu":
      await handleMainMenuCallback(chatId);
      break;
  }
};

export const POST = async (request: NextRequest) => {
  const secret = process.env.TELEGRAM_WEBHOOK_SECRET?.trim();
  if (secret || getTelegramRelayUrl() || getTelegramRelaySecret()) {
    if (!secret || !/^[A-Za-z0-9_-]{1,256}$/.test(secret))
      return NextResponse.json({ ok: false }, { status: 503 });
    if (
      !matchesTelegramSecret(
        request.headers.get("x-telegram-bot-api-secret-token"),
        secret
      )
    )
      return NextResponse.json({ ok: false }, { status: 401 });
  }

  const parsed = telegramUpdateSchema.safeParse(
    await request.json().catch(() => null)
  );
  if (!parsed.success) return NextResponse.json({ ok: false }, { status: 400 });

  const { message, callback_query: callbackQuery } = parsed.data;
  try {
    if (message) await processMessage(message);
    if (callbackQuery) await processCallbackQuery(callbackQuery);
    return NextResponse.json({ ok: true }, { status: 200 });
  } catch {
    console.error("Ошибка обработки Telegram webhook");
    return NextResponse.json({ ok: false }, { status: 200 });
  }
};

export async function GET() {
  return NextResponse.json({
    status: "active",
    message: "Capy Print Telegram Bot Webhook",
  });
}
