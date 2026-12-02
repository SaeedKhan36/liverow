CREATE INDEX lectures_course_id_id ON lectures(course_id, id);
CREATE INDEX enrollments_course_user_expires ON enrollments(course_id, user_id, expires);
