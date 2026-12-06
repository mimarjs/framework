---
"mimarjs": patch
---

Add the `redis` and `sqs` queue drivers, job chains and batches. The `redis` driver keeps jobs in Redis lists moved by Lua scripts, and with `REDIS_QUEUE_BLOCK_FOR` an idle worker waits on Redis for the next job. The `sqs` driver calls Amazon SQS with `fetch` and its own Signature Version 4 signing, with no AWS SDK. It long-polls, spends delays past 15 minutes in hops, keeps envelopes over 256 KB in the cache, and supports FIFO queues. `queue.chain([...])` runs jobs one after another with a `catch` job. `queue.batch([...])` runs jobs side by side, recorded in `job_batches`, with `then`, `catch` and `finally` jobs, `allowFailures()`, cancellation and `queue.findBatch(id)`. `Job.with(payload)` pairs a job with its payload, `queue.bulk([...])` queues many jobs at once, `job.batchId` names a job's batch, `queue:prune-batches` deletes old batch records, and the queue fake gains `assertChained` and `assertBatched`.
