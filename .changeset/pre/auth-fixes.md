---
"mimarjs": patch
---

Fixes found while adding accounts to the blog example. `unique()` and `exists()` work again on a column hidden with `.hidden()`, which only keeps it out of JSON; they still refuse a `password()` or `encrypted()` column, whose stored value nothing compares equal to. The `database` session driver fills the `user_id` column with the signed-in user's id (when it is an integer), and empties it on sign-out. `verified()` remembers the page an unverified user asked for, so the verification link takes them back to it. A second `min()` or `max()` on a rule replaces the first, so `v.password().min(1)` accepts a short password on a sign-in form instead of keeping the default 8.
