import { client, el, value, action, watch, line } from "../shared/browser";
const courseId = new URLSearchParams(location.search).get("course") || "intro";
watch("lectures", { courseId }, "lectures", (r) => {
  const node = line(r.title + (r.state ? " · " + r.state : ""));
  if (!r.state || r.state === "published") {
    const btn = document.createElement("button");
    btn.textContent = "Play";
    btn.onclick = async () => {
      const res = await fetch("/playback/" + r.id);
      if (res.ok)
        el<HTMLVideoElement>("player").src = (
          (await res.json()) as { url: string }
        ).url;
    };
    node.appendChild(btn);
  }
  return node;
});
action("upload", async () => {
  const file = el<HTMLInputElement>("file").files?.[0];
  if (!file) throw Error("Select a video");
  const { id } = await client.mutate<{ id: string }>("draft", {
    courseId,
    title: value("title"),
  });
  const r = await fetch("/upload/" + id, { method: "PUT", body: file });
  if (!r.ok) throw Error("Upload failed");
  await client.mutate("publish", { id });
});
