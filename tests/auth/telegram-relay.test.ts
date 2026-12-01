import assert from "node:assert/strict";
import { test } from "node:test";
import axios, { type AxiosRequestConfig } from "axios";
import { NextRequest } from "next/server";
import { POST } from "@/app/api/telegram/relay/route";
import { POST as webhook } from "@/app/api/telegram/webhook/route";
import type { Prisma } from "@/app/generated/prisma/client";
import { TELEGRAM_RELAY_MAX_BYTES } from "@/config/telegram-server";
import {
  answerTelegramCallbackQuery,
  sendTelegramMessage,
} from "@/lib/telegram";
import {
  formatOrderNotification,
  sendOrderNotification,
} from "@/lib/order-notifications";
import { sendCustomerStatusNotification } from "@/lib/notifications";
import type { TelegramSendMessageParams } from "@/lib/telegram-relay";
import { installDatabaseStub } from "./database-stub";
import {
  installNotificationEnv,
  notificationOrder,
} from "./order-notification-fixture";

const secret = "synthetic-relay-secret-for-tests-only";
const webhookSecret = "synthetic-webhook-secret-for-tests-only";
const relayUrl = "https://relay.example.test/api/telegram/relay";
const payload = {
  method: "sendMessage",
  params: { chat_id: "42", text: "Готово <b>№42</b>", parse_mode: "HTML" },
};

const request = (body: unknown = payload, authorization = `Bearer ${secret}`) =>
  new Request(relayUrl, {
    method: "POST",
    headers: {
      Authorization: authorization,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(body),
  });

const webhookRequest = (body: unknown, token?: string) =>
  new NextRequest("https://app.example.test/api/telegram/webhook", {
    method: "POST",
    headers: token ? { "X-Telegram-Bot-Api-Secret-Token": token } : undefined,
    body: JSON.stringify(body),
  });

test("relay sends ready text and buttons over HTTPS without sending the bot token", async (t) => {
  installNotificationEnv(t, {
    TELEGRAM_RELAY_URL: relayUrl,
    TELEGRAM_RELAY_SECRET: secret,
  });
  const send = t.mock.method(axios, "post", async () => ({
    data: { ok: true },
  }));
  const replyMarkup = {
    inline_keyboard: [[{ text: "Назад", callback_data: "main_menu" }]],
  };
  assert.equal(
    await sendTelegramMessage({
      chatId: "42",
      text: payload.params.text,
      replyMarkup,
    }),
    true
  );
  assert.equal(send.mock.callCount(), 1);
  const [url, body, options] = send.mock.calls[0].arguments as [
    string,
    unknown,
    AxiosRequestConfig,
  ];
  assert.equal(url, relayUrl);
  assert.deepEqual(body, {
    ...payload,
    params: { ...payload.params, reply_markup: replyMarkup },
  });
  assert.equal(options.headers?.Authorization, `Bearer ${secret}`);
  assert.equal(options.timeout, 20_000);
  assert.equal(options.maxRedirects, 0);
  assert.doesNotMatch(
    JSON.stringify(send.mock.calls[0].arguments),
    /test-bot-token/
  );
});

test("unset relay preserves direct delivery, including Markdown and callback answers", async (t) => {
  installNotificationEnv(t);
  const send = t.mock.method(axios, "post", async () => ({
    data: { ok: true },
  }));
  assert.equal(
    await sendTelegramMessage({
      chatId: -100123,
      text: "test",
      parseMode: "Markdown",
    }),
    true
  );
  assert.equal(await answerTelegramCallbackQuery("query-id"), true);
  const calls = send.mock.calls.map(
    (call) => call.arguments as [string, unknown, AxiosRequestConfig?]
  );
  assert.match(
    calls[0][0],
    /api\.telegram\.org\/bottest-bot-token\/sendMessage$/
  );
  assert.deepEqual(calls[0][1], {
    chat_id: -100123,
    text: "test",
    parse_mode: "Markdown",
  });
  assert.equal(calls[0][2]?.timeout, 10_000);
  assert.equal(calls[0][2]?.headers, undefined);
  assert.match(calls[1][0], /\/answerCallbackQuery$/);
  assert.deepEqual(calls[1][1], { callback_query_id: "query-id" });
});

test("invalid relay configuration fails closed without falling back to direct Telegram", async (t) => {
  installNotificationEnv(t, { TELEGRAM_RELAY_SECRET: secret });
  const log = t.mock.method(console, "error", () => {});
  const send = t.mock.method(axios, "post", async () => {
    throw new Error("must not send");
  });
  for (const url of [
    "invalid",
    "http://relay.example.test/api/telegram/relay",
    "https://user:password@relay.example.test/",
    `${relayUrl}?secret=private`,
    `${relayUrl}#secret`,
  ]) {
    process.env.TELEGRAM_RELAY_URL = url;
    assert.equal(
      await sendTelegramMessage({ chatId: "42", text: "private message" }),
      false
    );
  }
  process.env.TELEGRAM_RELAY_URL = relayUrl;
  for (const value of ["", "short"]) {
    process.env.TELEGRAM_RELAY_SECRET = value;
    assert.equal(
      await sendTelegramMessage({ chatId: "42", text: "private message" }),
      false
    );
  }
  assert.equal(send.mock.callCount(), 0);
  assert.doesNotMatch(
    JSON.stringify(log.mock.calls),
    /private|password|test-bot-token/
  );
});

test("relay timeout, rejection and malformed success never retry or expose secrets", async (t) => {
  installNotificationEnv(t, {
    TELEGRAM_RELAY_URL: relayUrl,
    TELEGRAM_RELAY_SECRET: secret,
  });
  const log = t.mock.method(console, "error", () => {});
  const send = t.mock.method(
    axios,
    "post",
    async (): Promise<{ data: unknown }> => {
      throw new axios.AxiosError(
        `private body ${secret} test-bot-token`,
        "ECONNABORTED"
      );
    }
  );
  assert.equal(
    await sendTelegramMessage({ chatId: "42", text: "private body" }),
    false
  );
  send.mock.mockImplementation(async () => ({ data: { ok: false } }));
  assert.equal(
    await sendTelegramMessage({ chatId: "42", text: "private body" }),
    false
  );
  send.mock.mockImplementation(async () => ({ data: "<html>login</html>" }));
  assert.equal(
    await sendTelegramMessage({ chatId: "42", text: "private body" }),
    false
  );
  assert.equal(send.mock.callCount(), 3);
  assert.doesNotMatch(
    JSON.stringify(log.mock.calls),
    /private body|synthetic-relay-secret|test-bot-token/
  );
});

test("receiver is disabled without a valid secret and rejects unauthorized requests before reading a body", async (t) => {
  installNotificationEnv(t);
  const send = t.mock.method(axios, "post", async () => {
    throw new Error("must not send");
  });
  assert.equal((await POST(request())).status, 503);
  process.env.TELEGRAM_RELAY_SECRET = "short";
  assert.equal((await POST(request())).status, 503);
  process.env.TELEGRAM_RELAY_SECRET = secret;
  for (const auth of ["", "Bearer wrong", `Basic ${secret}`]) {
    const input = request(undefined, auth);
    const response = await POST(input);
    assert.equal(response.status, 401);
    assert.equal(input.bodyUsed, false);
    assert.equal(response.headers.get("cache-control"), "no-store");
  }
  delete process.env.TELEGRAM_BOT_TOKEN;
  assert.equal((await POST(request())).status, 503);
  assert.equal(send.mock.callCount(), 0);
});

test("receiver accepts only known methods and fields, bounded bodies and valid JSON", async (t) => {
  installNotificationEnv(t, { TELEGRAM_RELAY_SECRET: secret });
  const send = t.mock.method(axios, "post", async () => {
    throw new Error("must not send");
  });
  for (const body of [
    null,
    {},
    { method: "setWebhook", params: { url: "https://evil.test" } },
    { ...payload, token: "other-bot" },
    { ...payload, params: { ...payload.params, chat_id: {} } },
    { ...payload, params: { ...payload.params, chat_id: 0 } },
    { ...payload, params: { ...payload.params, text: "" } },
    { ...payload, params: { ...payload.params, url: "http://internal.test" } },
    { ...payload, params: { ...payload.params, parse_mode: "unsupported" } },
  ]) {
    assert.equal((await POST(request(body))).status, 400);
  }
  assert.equal(
    (
      await POST(
        new Request(relayUrl, {
          method: "POST",
          headers: { Authorization: `Bearer ${secret}` },
          body: "{broken",
        })
      )
    ).status,
    400
  );
  const oversized = request({
    ...payload,
    params: { ...payload.params, text: "я".repeat(TELEGRAM_RELAY_MAX_BYTES) },
  });
  assert.equal((await POST(oversized)).status, 413);
  assert.equal(send.mock.callCount(), 0);
});

test("relay forwards long HTML with file links and measures Telegram limits in UTF-8 bytes", async (t) => {
  installNotificationEnv(t, { TELEGRAM_RELAY_SECRET: secret });
  const send = t.mock.method(axios, "post", async () => ({
    data: { ok: true },
  }));
  const job = notificationOrder.printJobs[0];
  const text = formatOrderNotification({
    ...notificationOrder,
    printJobs: [
      {
        ...job,
        files: Array.from({ length: 20 }, (_, index) => ({
          ...job.files[0],
          id: index + 1,
          fileName: `Документ ${index + 1}.pdf`,
          fileUrl: `https://example.test/print/${"a".repeat(850)}/${index + 1}.pdf`,
        })),
      },
    ],
  });
  assert.ok(text.length > 16_384);
  const params = { ...payload.params, text };
  assert.equal((await POST(request({ ...payload, params }))).status, 200);
  assert.deepEqual(send.mock.calls[0].arguments[1], params);

  assert.equal(
    (
      await POST(
        request({
          ...payload,
          params: { ...params, text: "я".repeat(16_385) },
        })
      )
    ).status,
    400
  );
  assert.equal(
    (
      await POST(
        request({
          ...payload,
          params: {
            ...payload.params,
            reply_markup: {
              inline_keyboard: [
                [{ text: "Кнопка", callback_data: "я".repeat(33) }],
              ],
            },
          },
        })
      )
    ).status,
    400
  );
  assert.equal(send.mock.callCount(), 1);
});

test("receiver sends directly even with an outgoing relay configured, returning success only after Telegram", async (t) => {
  installNotificationEnv(t, {
    TELEGRAM_RELAY_URL: relayUrl,
    TELEGRAM_RELAY_SECRET: secret,
  });
  const pending = Promise.withResolvers<{ data: { ok: boolean } }>();
  const send = t.mock.method(axios, "post", () => pending.promise);
  let settled = false;
  const response = POST(request()).then((value) => {
    settled = true;
    return value;
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(settled, false);
  assert.equal(send.mock.callCount(), 1);
  assert.match(String(send.mock.calls[0].arguments[0]), /api\.telegram\.org/);
  assert.deepEqual(send.mock.calls[0].arguments[1], payload.params);
  pending.resolve({ data: { ok: true } });
  const result = await response;
  assert.equal(result.status, 200);
  assert.deepEqual(await result.json(), { ok: true });
});

test("receiver returns a safe 502 on Telegram API/network failure and handles callback answers", async (t) => {
  installNotificationEnv(t, { TELEGRAM_RELAY_SECRET: secret });
  const log = t.mock.method(console, "error", () => {});
  const send = t.mock.method(
    axios,
    "post",
    async (): Promise<{ data: unknown }> => ({
      data: { ok: false, description: "private description" },
    })
  );
  let response = await POST(request());
  assert.equal(response.status, 502);
  assert.deepEqual(await response.json(), { ok: false });
  send.mock.mockImplementation(async () => {
    throw new Error("private description");
  });
  assert.equal((await POST(request())).status, 502);
  send.mock.mockImplementation(async () => ({ data: { ok: true } }));
  response = await POST(
    request({
      method: "answerCallbackQuery",
      params: { callback_query_id: "query-id" },
    })
  );
  assert.equal(response.status, 200);
  assert.match(
    String(send.mock.calls.at(-1)?.arguments[0]),
    /\/answerCallbackQuery$/
  );
  assert.doesNotMatch(JSON.stringify(log.mock.calls), /private description/);
});

test("webhook requires its own secret when sending or receiving relay requests", async (t) => {
  installNotificationEnv(t);
  const send = t.mock.method(axios, "post", async () => ({
    data: { ok: true },
  }));
  assert.equal((await webhook(webhookRequest({ update_id: 1 }))).status, 200);

  process.env.TELEGRAM_RELAY_URL = relayUrl;
  assert.equal((await webhook(webhookRequest({}))).status, 503);
  delete process.env.TELEGRAM_RELAY_URL;
  process.env.TELEGRAM_RELAY_SECRET = secret;
  assert.equal((await webhook(webhookRequest({}))).status, 503);

  process.env.TELEGRAM_WEBHOOK_SECRET = "invalid token";
  assert.equal((await webhook(webhookRequest({}))).status, 503);
  process.env.TELEGRAM_WEBHOOK_SECRET = webhookSecret;
  const update = { message: { chat: { id: 42 }, text: "/start" } };
  for (const token of [undefined, secret]) {
    const input = webhookRequest(update, token);
    assert.equal((await webhook(input)).status, 401);
    assert.equal(input.bodyUsed, false);
  }
  const invalid = { message: { chat: { id: "42" }, text: "/start" } };
  assert.equal(
    (await webhook(webhookRequest(invalid, webhookSecret))).status,
    400
  );
  assert.equal(send.mock.callCount(), 0);
});

test("staff/customer notifications and authorized bot callbacks use the relay without a local bot token", async (t) => {
  installNotificationEnv(t, {
    TELEGRAM_BOT_TOKEN: undefined,
    TELEGRAM_RELAY_URL: relayUrl,
    TELEGRAM_RELAY_SECRET: secret,
    TELEGRAM_WEBHOOK_SECRET: webhookSecret,
    VK_ADMIN_PEER_IDS: "",
  });
  const send = t.mock.method(axios, "post", async () => ({
    data: { ok: true },
  }));
  assert.equal(
    (await sendOrderNotification(notificationOrder)).telegram,
    "sent"
  );
  assert.equal(
    await sendCustomerStatusNotification({
      id: 42,
      status: "COMPLETED",
      updatedAt: new Date(),
      user: { telegramId: "42" },
    }),
    "sent"
  );
  const response = await webhook(
    webhookRequest(
      {
        callback_query: {
          id: "query-id",
          data: "hours",
          message: { chat: { id: 42 } },
        },
      },
      webhookSecret
    )
  );
  assert.equal(response.status, 200);
  assert.equal(send.mock.callCount(), 4);
  for (const call of send.mock.calls) assert.equal(call.arguments[0], relayUrl);
  const callback = send.mock.calls[2].arguments[1];
  assert.deepEqual(callback, {
    method: "answerCallbackQuery",
    params: { callback_query_id: "query-id" },
  });
});

test("each new order sends one Telegram message through its configured transport", async (t) => {
  installNotificationEnv(t, {
    TELEGRAM_RELAY_SECRET: secret,
    VK_ADMIN_PEER_IDS: "",
  });
  installDatabaseStub(t);
  const { prisma } = await import("@/lib/prisma");
  const { POST: createOrder } = await import("@/app/api/orders/route");
  t.mock.method(
    prisma,
    "$transaction",
    async (callback: (tx: Prisma.TransactionClient) => Promise<unknown>) =>
      callback(prisma)
  );
  t.mock.method(prisma.order, "findFirst", async () => null);
  const directUrl = "https://api.telegram.org/bottest-bot-token/sendMessage";
  const deliveries: unknown[] = [];
  const relayStatuses: number[] = [];
  const send = t.mock.method(
    axios,
    "post",
    async (url: string, body: unknown, options?: AxiosRequestConfig) => {
      if (url === relayUrl) {
        const response = await POST(
          request(body, String(options?.headers?.Authorization ?? ""))
        );
        relayStatuses.push(response.status);
        return { data: await response.json() };
      }
      if (url === directUrl) deliveries.push(body);
      return { data: { ok: url === directUrl } };
    }
  );

  const scenarios = [
    {
      platform: "telegram",
      provider: "TELEGRAM",
      label: "Telegram",
      relay: false,
    },
    { platform: "vk", provider: "VK", label: "ВКонтакте", relay: true },
    {
      platform: "telegram",
      provider: "TELEGRAM",
      label: "Telegram",
      relay: true,
    },
  ] as const;
  for (const [index, scenario] of scenarios.entries()) {
    if (scenario.relay) process.env.TELEGRAM_RELAY_URL = relayUrl;
    const identity = { provider: scenario.provider, externalUserId: "42" };
    const user = {
      ...notificationOrder.user,
      identities: [identity],
      role: "USER" as const,
    };
    const id = notificationOrder.id + index;
    const session = { identity: { ...identity, user } };
    t.mock.method(prisma.session, "findFirst", async () => session);
    t.mock.method(prisma.order, "create", async () => ({
      ...notificationOrder,
      id,
      user,
    }));
    const response = await createOrder(
      new NextRequest("https://app.example.test/api/orders", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${scenario.platform}_${"a".repeat(43)}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          urgency: notificationOrder.urgency,
          printJobs: notificationOrder.printJobs,
        }),
      })
    );
    assert.equal(response.status, 201);
    assert.equal((await response.json()).id, id);
    assert.deepEqual(
      send.mock.calls.map((call) => call.arguments[0]),
      scenario.relay ? [relayUrl, directUrl] : [directUrl]
    );
    assert.deepEqual(relayStatuses, scenario.relay ? [200] : []);
    assert.equal(deliveries.length, 1);
    const delivery = deliveries[0] as TelegramSendMessageParams;
    assert.equal(delivery.chat_id, "-100123");
    assert.ok(delivery.text.includes(`Новый заказ #${id}`));
    assert.ok(delivery.text.includes(`Платформа: ${scenario.label}`));
    send.mock.resetCalls();
    relayStatuses.length = 0;
    deliveries.length = 0;
  }
});
