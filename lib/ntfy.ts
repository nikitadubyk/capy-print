import axios from "axios";
import { notificationTransportCodes } from "@/config/notifications";
import { Urgency, type Order } from "@/types";
import type { NotificationResult } from "./types";

const NTFY_TIMEOUT = 5_000;
const pluralRules = new Intl.PluralRules("ru");

type NtfyOrder = Pick<Order, "id" | "urgency" | "printJobs">;

const formatOrderSummary = (order: NtfyOrder) => {
  const urgency =
    order.urgency === Urgency.SCHEDULED ? "Запланирован" : "Срочно";
  const fileCount = order.printJobs.reduce(
    (total, job) => total + job.files.length,
    0
  );
  const form = pluralRules.select(fileCount);
  const fileLabel =
    form === "one" ? "файл" : form === "few" ? "файла" : "файлов";

  return `Новый заказ №${order.id} · ${urgency}\n${fileCount} ${fileLabel} к печати`;
};

export const sendNtfyOrderNotification = async (
  order: NtfyOrder
): Promise<NotificationResult> => {
  const configuredUrl = process.env.NTFY_URL?.trim();
  if (!configuredUrl) return "skipped";

  const url = URL.parse(configuredUrl);
  if (
    url?.origin !== "https://ntfy.sh" ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/[A-Za-z0-9_-]{1,64}$/.test(url.pathname)
  ) {
    console.error("[Capy Print][ntfy] Некорректный адрес темы", {
      orderId: order.id,
    });
    return "unconfigured";
  }

  const token = process.env.NTFY_TOKEN?.trim();
  try {
    await axios.post(url.href, formatOrderSummary(order), {
      timeout: NTFY_TIMEOUT,
      maxRedirects: 0,
      headers: {
        "Content-Type": "text/plain; charset=utf-8",
        "X-Title": "Capy Print",
        ...(token && { Authorization: `Bearer ${token}` }),
      },
    });
    return "sent";
  } catch (error) {
    const transportError = axios.isAxiosError(error) ? error : null;
    const code = transportError?.code;
    console.error("[Capy Print][ntfy] Не удалось отправить уведомление", {
      orderId: order.id,
      status: transportError?.response?.status ?? null,
      code: code && notificationTransportCodes.has(code) ? code : "unknown",
    });
    return "failed";
  }
};
