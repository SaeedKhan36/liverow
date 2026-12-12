import { defineSync } from "@liverow/d1";
// Every change to the board lands on one topic, so each open tab hears about it.
export default defineSync({
  tasks: { key: "id", topics: ["board"] },
  activity: { key: "id", topics: ["board"] },
});
