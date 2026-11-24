CREATE INDEX videos_unfinished ON videos(created_at) WHERE state!='published';
