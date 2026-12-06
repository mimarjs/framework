---
"mimarjs": patch
---

`mimar eval` can import the application's own files: `mimar eval "(await import('app/models/user')).User.query().count()"`. Factories have `fake.pastDate()` and `fake.futureDate()` for date columns, and `make:factory` fills date columns with `fake.pastDate()`. `make:test` says to run the new file with `mimar test`.
