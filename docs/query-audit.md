# API query audit

## Measured changes

Local Miniflare, course Worker, guest reading the intro course. Each phase used the same database, 500 courses and 50,000 rows apiece in lectures, videos and enrollments. Each median covers 15 requests after one warmup and includes reading the JSON response. The before and after reads returned identical lecture data.

| Route | Before | After |
| --- | ---: | ---: |
| POST /sync/read, lectures | 33.1 ms | 9.7 ms |
| POST /sync/ticket, lectures | 14.3 ms | 6.4 ms |

D1 uses SQLite, which has no PostgreSQL-style `EXPLAIN ANALYZE` statement. The following measurements used SQLite 3.46.1, `ANALYZE` for planner statistics, `EXPLAIN QUERY PLAN`, and a separate execution with a progress callback counting virtual-machine instructions. Timings are warm medians of 31 executions with the callback disabled. The fixture distributes 100 lectures and 100 users per course. The access and playback measurements request the last course and a matching user. The pending page resumes after topic 049000 among 50,000 topics, half pending.

| SQL path | Before plan → after plan | VM steps before → after | SQL time before → after |
| --- | --- | ---: | ---: |
| Course access | SCAN enrollments once per input principal → SEARCH covering index on (course_id, user_id, expires) | 201,544 → 59 | 7.87 → 0.010 ms |
| Staff lectures | SCAN lecture ID index → SEARCH (course_id, id), then video primary-key lookup | 201,114 → 1,418 | 8.37 → 0.365 ms |
| Public lectures | Same lecture index change, video lookup also tests published state | 201,085 → 1,389 | 8.30 → 0.291 ms |
| Playback permission | SCAN enrollments inside EXISTS → SEARCH covering index on course, user and expiry range | 200,234 → 47 | 5.67 → 0.007 ms |
| D1 pending page | SCAN pending index from start → SEARCH pending index (topic>?) | 122,809 → 211 | 3.21 → 0.045 ms |

PostgreSQL was measured separately on the embedded server with `EXPLAIN (ANALYZE, BUFFERS)`, the generated tracking schema and 50,000 topics. Both versions returned 32 rows. The cursor is now a direct range predicate when present. The first page omits the predicate.

| PostgreSQL plan for a late page | Before | After |
| --- | --- | --- |
| Custom prepared plan | Index Cond on topic, 0.173 ms | Index Cond on topic, 0.064 ms |
| Generic prepared plan | Pending index scan, filter removed 24,500 rows, 695 shared buffer hits, 13.466 ms | Index Cond on topic > $1, 4 shared buffer hits, 0.066 ms |

These PostgreSQL timings are individual executions. The generic plan was explicitly forced to measure parameter reuse. The custom plan already sought to the cursor. The task-list plan used tasks_pkey and stopped after 100 rows. The clock read scanned the one-row metadata table and probed the topic primary key. The mutation change-list plan used _sync_log_xact.

## Route-to-query trace

The public dispatch is in `packages/server/index.ts`. Application SQL comes from the three example workers and the two CLI worker templates. This inventory covers the checked-in handlers and their conditional database work. Applications using the library can supply different SQL and authentication.

| Entry point | Database work |
| --- | --- |
| POST /sync/ticket | One application access query from the table below. Sign the ticket after checking the result. |
| POST /sync/read | A snapshot reads epoch from the singleton _sync_meta and version from _sync_topic by topic, executes access once per distinct query/arguments group, then executes every declared audience projection with a result limit. Courses executes both projections. |
| /sync/socket | The upgrade verifies the ticket and opens a room. Subscribe, refresh and alarm use the same grouped snapshot as /sync/read. Unsubscribe and heartbeat issue no application SQL. |
| POST /sync/mutate | Reserve the user/mutation ID, run guards and writes listed below, then read the changed topics. Tracking triggers and delivery are described below. |
| PUT /upload/:id | Read video state by primary key. After authentication and R2 upload, update draft to ready by ID. A failed conditional update checks ready/published by the same ID before deciding whether to delete the object. |
| GET /playback/:id | Read state by ID, then look up the same video with the intro/editor exemption or a correlated enrollment EXISTS by course, user and expiry. Return a signed URL. |
| GET /media/:id | Read video state by ID, verify the signed URL, then fetch from R2. |
| /login, static assets, preflight | Cookie signing, token verification and asset delivery use no application SQL. |

| App operation | Access and projection, or guard and writes |
| --- | --- |
| Chat messages / send | Membership uses (channel,user), including the batched JSON list for access. Messages seek (channel,id) below the page cursor in descending order and stop at 20. Send checks membership with EXISTS and inserts one message. |
| Shop inventory / stock | Access expands the supplied JSON users. Inventory walks products in integer-primary-key order and stops at 200. Stock checks editor identity and upserts one product by ID. |
| Shop order / orderStatus | Access filters the JSON users to editor, then the projection reads one order by ID. The mutation checks editor identity and upserts one order by ID. |
| Courses lectures / enroll | Access left-joins JSON users to enrollments on user and course. Both projections seek lectures by course in ID order and join videos by ID. Public also checks published state. Enroll checks editor identity and upserts the enrollment by ID. |
| Courses draft / publish | Draft checks editor identity, inserts the course on first use, then inserts one lecture and video. Publish guards with editor identity and EXISTS on a ready video by ID, then updates that video by ID. |
| Generated board tasks / addTask, both dialects | Expand the JSON users and read the first 100 tasks in primary-key order. AddTask checks non-guest identity and inserts one task. |

**Mutation internals.** D1 reserves _sync_mutation with the current MAX(_sync_log.id), checks session expiry and application guards, executes the writes, then groups the new log ID range by topic using the base stored under the composite mutation key. The integer primary key supports both the maximum and the range. On error the adapter looks up the saved result by (user_id, mutation_id). PostgreSQL uses a serializable transaction, the same composite key for reservation/replay, guards, application writes, then groups log entries for the current transaction using _sync_log_xact. Expiry is checked before commit. A serialization/deadlock retry can also lock _sync_meta.

**Tracking and delivery.** D1 pre-insert triggers check displaced rows by their configured keys and stage affected topics under _sync_pending(table_name,topic). After-row triggers deduplicate old/new/staged topic values, upsert _sync_topic by its key, append _sync_log and clear staged rows where applicable. PostgreSQL tracking functions deduplicate each row's affected topic array and perform a keyed topic upsert and log insert per distinct topic. Delivery reads the topic clock and singleton epoch, refreshes viewer groups and acknowledges by topic and epoch. PostgreSQL locks the topic row before acknowledgement. Room registration, sweep state and the backlog cursor use Durable Object storage.

**Scheduled queries and N+1.** The sweep pages the existing pending-topic partial index in groups of 32 and notifies each topic. D1 history cleanup checks the oldest row of each of _sync_log and _sync_mutation and examines up to 500 row IDs per delete. PostgreSQL selects up to 500 expired tuple IDs per table, with existing created_at indexes. In courses, cleanup previously selected up to 50 expired unfinished videos and issued a claim and guarded deletion for each. A full batch took 101 application SQL statements and 50 R2 delete calls. It now claims up to 50 with one UPDATE … RETURNING, deletes their objects in one R2 call, and deletes matching lectures in one guarded SQL statement. Cascades delete the video rows. A failed object deletion leaves the claims eligible for retry. The selection uses the existing videos_unfinished partial index.

**Remaining scans and fan-out.** The one-row metadata scan, bounded ordered inventory/task pages and iterations over supplied JSON users or affected topic values have bounded work relative to their inputs. Public lecture reads can still examine every lecture *in the selected course* if few videos are published. SQLite can show conditional child-table foreign-key checks in parent INSERT plans. A new course insert with 50,000 rows in each child table took 365 VM steps before the migration, so those plan entries did not translate into child-table walks on that path. Room delivery scales with affected topics and distinct subscriptions. Normal reads batch users and do not issue a database request per result row or viewer. A failed group batch probes the clock then retries each group individually to isolate the failure.
