import { defineSync } from "@liverow/d1";
// Each visitor's board is its own topic, so a change reaches only that board's tabs.
export default defineSync({
  tasks: { key: ["board", "id"], topics: ["board:{board}"] },
  activity: { key: "id", topics: ["board:{board}"] },
});
