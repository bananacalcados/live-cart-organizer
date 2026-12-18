import { withAccessLog } from "../_shared/withAccessLog.ts";
import { photoAiStore } from "../_shared/photo-ai-jobs.ts";
import { createHandler } from "./handler.ts";

Deno.serve(withAccessLog("photo-ai-job-done", createHandler({ secret: Deno.env.get("PHOTO_SERVICE_WEBHOOK_SECRET"), now: () => Date.now(), store: photoAiStore })));
