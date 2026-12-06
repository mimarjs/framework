---
"mimarjs": patch
---

`schedule:work` no longer runs a minute's tasks twice when its timer fires a millisecond or two before the clock reaches the minute: it waits until the clock gets there, so a task reading `now()` sees its own minute, and a minute runs once even when the clock is set back a little within it. Tasks that repeat within the minute wait the same way.
