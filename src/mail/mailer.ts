import { SESv2Client, SendEmailCommand, type SendEmailCommandInput } from '@aws-sdk/client-sesv2';
import { ConfigError, isDevLike, type Config } from '../config.js';

export interface MailMessage {
  to: string;
  subject: string;
  text: string;
}

export interface Mailer {
  send(msg: MailMessage): Promise<void>;
}

const inFlight = new WeakMap<Mailer, Set<Promise<void>>>();

/**
 * Sends without blocking the request, so a request does the same awaited work whether or not mail
 * goes out (no timing signal for account discovery) and a slow mail provider cannot stall it.
 * Failures are logged with the subject only: never the recipient's code, token or link.
 */
export function sendInBackground(mailer: Mailer, msg: MailMessage): void {
  let p: Promise<void>;
  try {
    p = Promise.resolve(mailer.send(msg));
  } catch (err) {
    p = Promise.reject(err);
  }
  const tracked = p
    .catch((err: unknown) => {
      console.error(`mail: sending "${msg.subject}" failed: ${(err as Error)?.message ?? String(err)}`);
    })
    .finally(() => pending.delete(tracked));
  const pending = inFlight.get(mailer) ?? new Set<Promise<void>>();
  inFlight.set(mailer, pending);
  pending.add(tracked);
}

/** Waits for the background sends started so far on this mailer (tests and graceful shutdown). */
export async function flushBackgroundMail(mailer: Mailer): Promise<void> {
  await Promise.all([...(inFlight.get(mailer) ?? [])]);
}

/** Development/test mailer: writes the message to stdout instead of sending it. Refused outside dev/test. */
export class ConsoleMailer implements Mailer {
  async send(msg: MailMessage): Promise<void> {
    console.log(`[mail] to=${msg.to} subject=${msg.subject}\n${msg.text}`);
  }
}

/** The one method of the SES client that SesMailer uses, so tests can pass a fake with no network. */
export interface SesSender {
  send(cmd: SendEmailCommand): Promise<unknown>;
}

/** Sends plain-text mail through Amazon SES v2. Credentials come from the default AWS provider chain. */
export class SesMailer implements Mailer {
  private readonly client: SesSender;
  constructor(
    private readonly from: string,
    opts: { region?: string; client?: SesSender } = {},
  ) {
    this.client = opts.client ?? new SESv2Client({ region: opts.region });
  }

  static input(from: string, msg: MailMessage): SendEmailCommandInput {
    return {
      FromEmailAddress: from,
      Destination: { ToAddresses: [msg.to] },
      Content: {
        Simple: {
          Subject: { Data: msg.subject, Charset: 'UTF-8' },
          Body: { Text: { Data: msg.text, Charset: 'UTF-8' } },
        },
      },
    };
  }

  async send(msg: MailMessage): Promise<void> {
    await this.client.send(new SendEmailCommand(SesMailer.input(this.from, msg)));
  }
}

/** The mailer for this environment: console in dev/test, SES everywhere else. */
export function createMailer(cfg: Config): Mailer {
  if (isDevLike(cfg)) return new ConsoleMailer();
  if (!cfg.sesFrom || !cfg.sesRegion) throw new ConfigError('SES_FROM and SES_REGION must be set');
  return new SesMailer(cfg.sesFrom, { region: cfg.sesRegion });
}

/** Throws when a dev-only mailer is given to an app outside dev/test. */
export function assertMailerAllowed(cfg: Config, mailer: Mailer): void {
  if (!isDevLike(cfg) && mailer instanceof ConsoleMailer) {
    throw new ConfigError(`APP_ENV=${cfg.appEnv}: ConsoleMailer is for dev/test only; configure SES`);
  }
}
