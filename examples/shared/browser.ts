import { createClient } from "@liverow/client";
export const client = createClient();
export const el = <T extends HTMLElement>(id: string) =>
  document.getElementById(id) as T;
export const value = (id: string) => el<HTMLInputElement>(id).value;
export function action(id: string, fn: () => Promise<void>) {
  el(id).addEventListener("submit", async (e) => {
    e.preventDefault();
    const button = (e.target as HTMLFormElement).querySelector("button")!;
    button.disabled = true;
    try {
      await fn();
      el("message").textContent = "Saved";
    } catch (err) {
      el("message").textContent = String(err);
    } finally {
      button.disabled = false;
    }
  });
}
action("login", async () => {
  const r = await fetch("/login", { method: "POST", body: value("password") });
  if (!r.ok) throw Error("Login failed");
  location.reload();
});
export function watch(
  query: string,
  args: unknown,
  list: string,
  draw: (row: any) => HTMLElement,
) {
  const render = () => {
    const view = client.get(query, args);
    el(list + "-status").textContent = view.status;
    el(list).replaceChildren(...(view.data ?? []).map(draw));
  };
  client.watch(query, args, render);
  render();
}
export function line(text: string) {
  const node = document.createElement("li");
  node.textContent = text;
  return node;
}
