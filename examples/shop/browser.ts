import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { createLiveQueryHook } from "@liverow/react";
import type { Client } from "@liverow/client";
import { client as shared, el, value, action } from "../shared/browser";
import type { ShopApi } from "./worker";

const client = shared as unknown as Client<ShopApi>;

const useLiveQuery = createLiveQueryHook(client);
function Stock() {
  const { status, data } = useLiveQuery("inventory", {});
  const products = data ?? [];
  return h(
    "section",
    null,
    h("p", { id: "stock-status" }, status),
    h(
      "ul",
      { id: "stock" },
      products.map((p) =>
        h("li", { key: p.id }, `Product ${p.id} · ${p.stock} in stock`),
      ),
    ),
  );
}
function Orders() {
  const { status, data } = useLiveQuery("order", { id: 1 });
  const orders = data ?? [];
  return h(
    "section",
    null,
    h("p", { id: "orders-status" }, status),
    h(
      "ul",
      { id: "orders" },
      orders.map((o) => h("li", { key: o.id }, `Order ${o.id} · ${o.status}`)),
    ),
  );
}
createRoot(el("inventory-live")).render(h(Stock));
createRoot(el("orders-live")).render(h(Orders));
action("adjust", async () => {
  await client.mutate("stock", {
    id: Number(value("product")),
    stock: Number(value("quantity")),
  });
});
action("track", async () => {
  await client.mutate("orderStatus", {
    id: 1,
    status: value("state") as "received" | "shipped",
  });
});
