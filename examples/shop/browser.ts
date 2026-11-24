import { createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { createLiveQueryHook } from "@liverow/react";
import { client, el, value, action } from "../shared/browser";

const useLiveQuery = createLiveQueryHook(client);
function Stock() {
  const { status, data } = useLiveQuery("inventory", {});
  const products = (data ?? []) as { id: number; stock: number }[];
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
  const orders = (data ?? []) as { id: number; status: string }[];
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
  await client.mutate("orderStatus", { id: 1, status: value("state") });
});
