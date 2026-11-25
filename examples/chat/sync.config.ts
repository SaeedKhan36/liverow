import { defineSync } from "@liverow/d1";
export default defineSync({
  messages: { key: "id", topics: ["channel:{channel}"] },
  members: { key: ["channel", "user"], topics: ["channel:{channel}"] },
});
