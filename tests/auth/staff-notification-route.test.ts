import assert from "node:assert/strict";
import { test } from "node:test";
import axios from "axios";
import { NextRequest } from "next/server";
import { installDatabaseStub } from "./database-stub";
import {
  installNotificationEnv,
  notificationOrder,
} from "./order-notification-fixture";

test("order creation persists before delivery and remains successful when any/all notification channels fail", async (t) => {
  const ntfyUrl = "https://ntfy.sh/test-orders-topic";
  installNotificationEnv(t, {
    NTFY_URL: ntfyUrl,
    NTFY_TOKEN: "test-ntfy-token",
  });
  installDatabaseStub(t);
  const { prisma } = await import("@/lib/prisma");
  t.mock.method(prisma, "$transaction", async (callback: any) =>
    callback(prisma)
  );
  t.mock.method(prisma.order, "findFirst", async () => null);
  const { POST } = await import("@/app/api/orders/route");
  const log = t.mock.method(console, "error", () => {});
  const user = { ...notificationOrder.user, role: "USER" as const };
  t.mock.method(prisma.session, "findFirst", async () => ({
    identity: { provider: "VK", externalUserId: "516072459", user },
  }));
  let saved = 0;
  t.mock.method(prisma.order, "create", async ({ data }: any) => {
    assert.equal(data.userId, 6);
    saved++;
    return { ...notificationOrder, user };
  });
  const peers: string[] = [];
  let ntfyAttempts = 0;
  let failures = { telegram: false, vk: false, ntfy: false };
  t.mock.method(axios, "post", async (url: string, params: unknown) => {
    assert.ok(saved > 0);
    if (url.includes("api.telegram.org")) {
      if (failures.telegram)
        throw new axios.AxiosError("mock network failure", "ECONNRESET");
      return { data: { ok: true } };
    }
    if (url === ntfyUrl) {
      ntfyAttempts++;
      assert.equal(params, "Новый заказ №62 · Срочно\n1 файл к печати");
      if (failures.ntfy)
        throw new axios.AxiosError(
          `${ntfyUrl} test-ntfy-token`,
          "ECONNABORTED"
        );
      return { data: { event: "message" } };
    }
    peers.push((params as URLSearchParams).get("peer_id")!);
    return {
      data: failures.vk ? { error: { error_code: 901 } } : { response: 901 },
    };
  });
  const request = () =>
    new NextRequest("http://localhost/api/orders", {
      method: "POST",
      headers: {
        Authorization: `Bearer vk_${"a".repeat(43)}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        urgency: "ASAP",
        printJobs: notificationOrder.printJobs,
        vkAdminPeerIds: [999],
        ntfyUrl: "https://ntfy.sh/client-supplied-topic",
      }),
    });
  for (const scenario of [
    { telegram: false, vk: false, ntfy: true },
    { telegram: true, vk: false, ntfy: false },
    { telegram: true, vk: true, ntfy: true },
  ]) {
    failures = scenario;
    const response = await POST(request());
    assert.equal(response.status, 201);
    const body = await response.text();
    assert.equal(JSON.parse(body).id, 62);
    assert.doesNotMatch(body, /test-orders-topic|test-ntfy-token/);
  }
  assert.equal(saved, 3);
  assert.equal(ntfyAttempts, 3);
  assert.deepEqual(peers, ["42", "43", "42", "43", "42", "43"]); // Client input cannot choose staff recipients.
  const ntfyFailures = log.mock.calls.filter((call) =>
    String(call.arguments[0]).startsWith("[Capy Print][ntfy]")
  );
  assert.deepEqual(
    ntfyFailures.map((call) => call.arguments[1]),
    [
      { orderId: 62, status: null, code: "ECONNABORTED" },
      { orderId: 62, status: null, code: "ECONNABORTED" },
    ]
  );
  assert.doesNotMatch(
    JSON.stringify(log.mock.calls),
    /test-orders-topic|test-ntfy-token/
  );
});
