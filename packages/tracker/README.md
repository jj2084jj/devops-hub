# my-cms-tracker

Zero-dependency lightweight browser analytics tracker for **My CMS**.

- 5s / 10-event client-side batching
- `navigator.sendBeacon` with `text/plain` (zero CORS preflight)
- 1s duplicate event deduplication
- Automatic `dev` / `prod` environment detection & `cms_opt_out` support

```ts
import { initTracker, track } from "my-cms-tracker";

initTracker({
  endpoint: "http://localhost:8090/api/v1/events",
  serviceId: "my-app",
});

track("page_view");
```
