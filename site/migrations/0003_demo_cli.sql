-- Change only the original sample command on new, reset and existing demo boards.
UPDATE seed_tasks SET title = 'npx @liverow/cli init'
WHERE id = 7 AND title = 'npx @liverow/cli@alpha init';

UPDATE tasks SET title = 'npx @liverow/cli init'
WHERE id = 7 AND title = 'npx @liverow/cli@alpha init';

UPDATE activity SET title = 'npx @liverow/cli init'
WHERE task_id = 7 AND title = 'npx @liverow/cli@alpha init';
