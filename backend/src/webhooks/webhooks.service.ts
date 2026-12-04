import { Injectable, Logger } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { createHmac } from 'crypto';
import { MetricsService } from '../metrics/metrics.service';
import { mapLimit } from '../common/concurrency';
import { envNum } from '../config/env.validation';
import { VideoRecord, VideoDocument } from '../videos/schemas/video.schema';
import { videoToPublic } from '../videos/video-public';

/** Delay before retry N (1-based). The last value repeats. */
const BACKOFF_MS = [30e3, 2 * 60e3, 10 * 60e3, 30 * 60e3, 60 * 60e3, 2 * 3600e3, 6 * 3600e3];
const LEASE_MS = 2 * 60e3;

/**
 * Sends "video.ready" to the callbackUrl given at INIT.
 * Delivery state lives in MongoDB, so retries survive restarts and only one replica sends each attempt.
 *
 * Request: POST callbackUrl, JSON body {event, sentAt, video}.
 * If WEBHOOK_SECRET is set, headers X-Webhook-Timestamp and
 * X-Webhook-Signature: sha256=HMAC_SHA256(secret, `${timestamp}.${body}`) are added.
 */
@Injectable()
export class WebhooksService {
  private readonly logger = new Logger(WebhooksService.name);

  constructor(
    @InjectModel(VideoRecord.name) private readonly videoModel: Model<VideoDocument>,
    private readonly metrics: MetricsService,
  ) {}

  maxAttempts() {
    return envNum('WEBHOOK_MAX_ATTEMPTS', 8);
  }

  /** Fire-and-forget first attempt right after a video becomes ready. */
  trigger(id: string | Types.ObjectId) {
    void this.deliver(String(id)).catch((err) =>
      this.logger.warn(`webhook ${id}: ${err?.message || err}`),
    );
  }

  /** Deliver everything that is due. Called by the scheduler. */
  async processDue(limit = 50) {
    const due = await this.videoModel
      .find({ webhookStatus: 'pending', webhookNextAt: { $lte: new Date() } })
      .select('_id')
      .limit(limit)
      .lean();
    const results = await mapLimit(due, 5, (d) => this.deliver(String(d._id)));
    return {
      attempted: results.filter((r) => r !== 'skipped').length,
      sent: results.filter((r) => r === 'sent').length,
    };
  }

  async deliver(id: string): Promise<'sent' | 'retry' | 'failed' | 'skipped'> {
    const now = new Date();
    // Claim the attempt with a lease so no other replica sends it at the same time.
    const doc: any = await this.videoModel
      .findOneAndUpdate(
        { _id: id, webhookStatus: 'pending', webhookNextAt: { $lte: now } },
        {
          $set: { webhookNextAt: new Date(now.getTime() + LEASE_MS) },
          $inc: { webhookAttempts: 1 },
        },
        { new: true },
      )
      .lean();
    if (!doc || !doc.callbackUrl) return 'skipped';

    const body = JSON.stringify({
      event: 'video.ready',
      sentAt: now.toISOString(),
      video: videoToPublic(doc),
    });
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'User-Agent': 'seaweed-media-dashboard-webhook/1',
      'X-Webhook-Event': 'video.ready',
      'X-Webhook-Id': `${doc._id}:${doc.webhookAttempts}`,
    };
    const secret = (process.env.WEBHOOK_SECRET || '').trim();
    if (secret) {
      const ts = String(Math.floor(now.getTime() / 1000));
      headers['X-Webhook-Timestamp'] = ts;
      headers['X-Webhook-Signature'] =
        'sha256=' + createHmac('sha256', secret).update(`${ts}.${body}`).digest('hex');
    }

    let error = '';
    try {
      const res = await fetch(doc.callbackUrl, {
        method: 'POST',
        headers,
        body,
        redirect: 'manual',
        signal: AbortSignal.timeout(10_000),
      });
      if (res.ok) {
        await this.videoModel.updateOne(
          { _id: doc._id },
          { $set: { webhookStatus: 'sent', webhookLastError: '' } },
        );
        this.metrics.webhooks.inc({ result: 'sent' });
        return 'sent';
      }
      error = `HTTP ${res.status}`;
    } catch (err: any) {
      error = String(err?.cause?.code || err?.name || err?.message || err);
    }

    const attempts = doc.webhookAttempts || 1;
    if (attempts >= this.maxAttempts()) {
      await this.videoModel.updateOne(
        { _id: doc._id },
        { $set: { webhookStatus: 'failed', webhookLastError: error } },
      );
      this.metrics.webhooks.inc({ result: 'failed' });
      this.logger.warn(`webhook ${id} gave up after ${attempts} attempts: ${error}`);
      return 'failed';
    }
    const delay = BACKOFF_MS[Math.min(attempts - 1, BACKOFF_MS.length - 1)];
    await this.videoModel.updateOne(
      { _id: doc._id },
      {
        $set: {
          webhookNextAt: new Date(Date.now() + delay),
          webhookLastError: error,
        },
      },
    );
    this.metrics.webhooks.inc({ result: 'retry' });
    return 'retry';
  }
}
