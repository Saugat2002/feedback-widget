/** Next.js App Router, one line in `app/api/feedback/route.ts`:
 *   export { POST } from "@saugat2002/feedback-widget/next";
 * Posts to Slack with SLACK_BOT_TOKEN and SLACK_CHANNEL_ID (see `npx @saugat2002/feedback-widget init`). */

import { createFeedbackHandler } from "./server";

export const POST = createFeedbackHandler();
