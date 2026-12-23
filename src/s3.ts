/** Keeps feedback screenshots in an S3 bucket (or R2, MinIO, any S3-compatible store).
 *
 *   import { createFeedbackHandler } from "@saugat2002/feedback-widget/server";
 *   import { s3Screenshots } from "@saugat2002/feedback-widget/s3";
 *   export const POST = createFeedbackHandler({ saveScreenshot: s3Screenshots() });
 *
 * Needs `npm install @aws-sdk/client-s3`. Credentials come from the AWS SDK's usual chain
 * (AWS_ACCESS_KEY_ID/AWS_SECRET_ACCESS_KEY, an instance or task role, SSO, …) and stay on
 * the server. Objects are written private; keep the bucket private too. */
import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";

import type { Feedback } from "./server.js";

export type S3ScreenshotOptions = {
  /** Default: FEEDBACK_S3_BUCKET. */
  bucket?: string;
  /** Default: AWS_REGION, then AWS_DEFAULT_REGION, then us-east-1 ("auto" for R2). */
  region?: string;
  /** Key prefix. Default: FEEDBACK_S3_PREFIX, else "feedback/". Keys are
   * <prefix><year>/<month>/<random id>.<png|jpeg|webp>. */
  prefix?: string;
  /** For S3-compatible stores (R2, MinIO). Default: FEEDBACK_S3_ENDPOINT. */
  endpoint?: string;
  /** Where the objects can be opened, e.g. a CloudFront or R2 domain that requires sign-in;
   * the link is <publicUrl>/<key>. Default: FEEDBACK_S3_PUBLIC_URL. Without it the
   * location is given as s3://<bucket>/<key>. */
  publicUrl?: string;
  /** Your own client (custom credentials, tests). Default: a new S3Client. */
  client?: Pick<S3Client, "send">;
};

export function s3Screenshots(options: S3ScreenshotOptions = {}) {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env ?? {};
  const pick = (value: string | undefined, name: string) => (value ?? env[name])?.trim() || undefined;
  const bucket = pick(options.bucket, "FEEDBACK_S3_BUCKET");
  if (!bucket) throw new Error("[feedback-widget] s3Screenshots: set FEEDBACK_S3_BUCKET or pass `bucket`.");
  const endpoint = pick(options.endpoint, "FEEDBACK_S3_ENDPOINT");
  const region = options.region ?? (env.AWS_REGION || env.AWS_DEFAULT_REGION || "us-east-1");
  const prefix = options.prefix ?? env.FEEDBACK_S3_PREFIX ?? "feedback/";
  const publicUrl = pick(options.publicUrl, "FEEDBACK_S3_PUBLIC_URL")?.replace(/\/+$/, "");
  let client = options.client;

  return async (screenshot: NonNullable<Feedback["screenshot"]>, feedback: Feedback): Promise<string> => {
    // Made on first use, so a missing region or credentials fail a request, not the import.
    client ??= new S3Client({ region, ...(endpoint && { endpoint, forcePathStyle: true }) });
    const at = feedback.receivedAt;
    const month = String(at.getUTCMonth() + 1).padStart(2, "0");
    const ext = screenshot.type.split("/")[1];
    const key = `${prefix}${at.getUTCFullYear()}/${month}/${crypto.randomUUID()}.${ext}`;
    await client.send(
      new PutObjectCommand({
        Bucket: bucket,
        Key: key,
        Body: screenshot.bytes,
        ContentType: screenshot.type,
        ContentLength: screenshot.bytes.byteLength,
      }),
    );
    return publicUrl ? `${publicUrl}/${key}` : `s3://${bucket}/${key}`;
  };
}
