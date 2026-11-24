import { defineSync } from "@liverow/d1";
export default defineSync({
  videos: { key: "id", topics: ["course:{course_id}"] },
  courses: {
    key: "id",
    topics: ["course:{id}", "catalog"],
  },
  lectures: {
    key: "id",
    topics: ["course:{course_id}"],
  },
  enrollments: {
    key: "id",
    topics: ["course:{course_id}", "user:{user_id}"],
  },
});
