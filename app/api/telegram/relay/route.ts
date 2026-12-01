import {
  getTelegramBotToken,
  getTelegramRelaySecret,
  TELEGRAM_RELAY_MAX_BYTES,
} from "@/config/telegram-server";
import { telegramRelayRequestSchema } from "@/lib/telegram-relay";
import {
  matchesTelegramSecret,
  sendTelegramRequestDirect,
} from "@/lib/telegram";

export const runtime = "nodejs";
export const maxDuration = 30;

const respond = (ok: boolean, status: number) =>
  Response.json({ ok }, { status, headers: { "Cache-Control": "no-store" } });

export const POST = async (request: Request) => {
  const secret = getTelegramRelaySecret();
  if (!secret) return respond(false, 503);
  if (
    !matchesTelegramSecret(
      request.headers.get("authorization"),
      `Bearer ${secret}`
    )
  )
    return respond(false, 401);
  const token = getTelegramBotToken();
  if (!token) return respond(false, 503);

  // Bound the stream itself: do not trust Content-Length or buffer an unlimited body.
  const reader = request.body?.getReader();
  if (!reader) return respond(false, 400);
  const chunks: Uint8Array[] = [];
  let size = 0;
  let body: unknown;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > TELEGRAM_RELAY_MAX_BYTES) {
        await reader.cancel();
        return respond(false, 413);
      }
      chunks.push(value);
    }
    body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    return respond(false, 400);
  } finally {
    reader.releaseLock();
  }
  const parsed = telegramRelayRequestSchema.safeParse(body);
  if (!parsed.success) return respond(false, 400);
  const ok = await sendTelegramRequestDirect(parsed.data, token);
  return respond(ok, ok ? 200 : 502);
};
