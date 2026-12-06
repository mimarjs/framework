---
"mimarjs": patch
---

Add the HTTP client, `mimarjs/http-client`: `http.get`, `post`, `put`, `patch`, `delete` and `head` with `query`, `headers` and one `json`, `form`, `multipart` or raw body; clients built with `baseUrl`, `withHeaders`, `withToken`, `withBasicAuth`, `acceptJson`, `timeout`, `retry` (with backoff and `Retry-After`) and `throw`; responses read as JSON, text, bytes, a stream or server-sent events; `http.pool()` for concurrent requests; and `http.safe()` for URLs that users supply, which refuses private, loopback, link-local and metadata addresses, pins the address it checked, checks each redirect and caps the response size. Requests stop when their unit of work ends, and each attempt is traced on `mimar:httpClient.request`. Tests fake requests with `http.fake()`, `http.response()`, `http.sequence()` and `http.failedConnection()`, assert with `assertSent` and the rest, and `preventStrayRequests: true` in `defineTests()` keeps every test off the network.
