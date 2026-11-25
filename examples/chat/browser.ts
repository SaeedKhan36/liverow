import { createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { createClient } from "@liverow/client";
import { createLivePagesHook } from "@liverow/react";
import type { ChatApi } from "./worker";

// The sample takes its login token from the address, so each tab can be a different person.
const token = location.hash.slice(1);
const me = token
  ? (JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")))
      .sub as string)
  : "";
const client = createClient<ChatApi>({
  headers: (): Record<string, string> =>
    token ? { Authorization: "Bearer " + token } : {},
});
const useLivePages = createLivePagesHook(client);
const channel = "general",
  size = 20;
const newest = { channel, before: null };
let pending = Number.MAX_SAFE_INTEGER;
function Chat() {
  const { rows, status, more, loadMore } = useLivePages("messages", {
    size,
    first: newest,
    next: (last) => ({ channel, before: last.id }),
  });
  const [draft, setDraft] = useState("");
  const [notice, setNotice] = useState("");
  async function send(event: { preventDefault(): void }) {
    event.preventDefault();
    const text = draft;
    const id = --pending;
    setDraft("");
    setNotice("");
    try {
      await client.mutate(
        "send",
        { channel, text },
        {
          optimistic: (show) =>
            show("messages", newest, (list) => [
              { id, author: me, text },
              ...list,
            ]),
        },
      );
    } catch {
      setNotice("Not sent: " + text);
      setDraft(text);
    }
  }
  return h(
    "section",
    null,
    h("p", null, "Signed in as ", h("b", { id: "me" }, me || "nobody")),
    h("p", { id: "status" }, status),
    status === "denied" && h("p", null, "You cannot read this channel."),
    h(
      "form",
      { onSubmit: send },
      h("input", {
        id: "draft",
        "aria-label": "Message",
        value: draft,
        maxLength: 500,
        required: true,
        onChange: (e: { target: { value: string } }) =>
          setDraft(e.target.value),
      }),
      h("button", { type: "submit" }, "Send"),
    ),
    h("p", { id: "notice", role: "status" }, notice),
    h(
      "ul",
      { id: "messages" },
      rows.map((m) =>
        h("li", { key: m.id }, h("b", null, m.author), " ", m.text),
      ),
    ),
    more && h("button", { id: "more", onClick: loadMore }, "Load older"),
  );
}
createRoot(document.getElementById("chat")!).render(h(Chat));
