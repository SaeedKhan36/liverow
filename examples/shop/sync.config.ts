import { defineSync } from "@liverow/d1";
export default defineSync({
  products: {
    key: "id",
    topics: ["product:{id}", "inventory"],
  },
  orders: {
    key: "id",
    topics: ["order:{id}"],
  },
  order_lines: {
    key: ["order_id", "product_id"],
    topics: ["order:{order_id}", "product:{product_id}"],
  },
});
