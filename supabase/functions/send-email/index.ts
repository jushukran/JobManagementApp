// Sends queued transactional emails (public.email_log) through Resend.
//
// The database decides what to send: triggers and enqueue_job_reminders() queue one row per event, with a
// snapshot of what the email shows. This function claims due rows (claim_emails), renders them, sends each with
// its row id as Resend's Idempotency-Key (a retried claim can't send twice), and records the result
// (finish_email). It takes no input and only sends what is already queued, so an unauthenticated call can do no
// more than send early. Deploy with --no-verify-jwt (the project's ECC signing key; see CLAUDE.md).
//
// Env: RESEND_API_KEY; APP_URL (the web app, for links); EMAIL_FROM (a sender on a domain verified in Resend,
// default onboarding@resend.dev, which Resend only delivers to the account's own address); EMAIL_TEST_TO
// (optional: deliver every email to this address instead, for testing with the sandbox sender).
// From name = the business's name; Reply-To = its settings email (else an owner's), so replies reach the business.
//
// Called every minute while something is due, by pg_cron + pg_net (run once in the SQL Editor; needs both):
//   select cron.schedule('send-queued-emails', '* * * * *',
//     $$select net.http_post('https://<project-ref>.supabase.co/functions/v1/send-email', timeout_milliseconds => 60000)
//       where public.email_due()$$);
// (pg_net's default 5 s timeout is shorter than a batch takes; the send still finishes, but the call logs a timeout.)

import { createClient } from 'npm:@supabase/supabase-js@2';

const BATCH = 20;
const MAX_BATCHES = 5;
// Resend's default limit is a few requests per second per team.
const GAP_MS = 600;

type EmailRow = {
  id: string;
  kind: 'request_new' | 'request_answered' | 'quote_sent' | 'invoice_sent' | 'job_reminder';
  to_email: string;
  payload: Record<string, unknown>;
};

type Line = { description: string; quantity: number; unit_price_cents: number; amount_cents: number };

type Rendered = {
  subject: string;
  html: string;
  text: string;
  attachments?: { filename: string; content: string }[];
};

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

function requireEnv(name: string): string {
  const value = Deno.env.get(name);
  if (!value) throw new Error(`${name} is not set for this function`);
  return value;
}

/** The project's secret key: the new-style key named `default` if present, else the legacy one (retiring in 2027). */
function secretKey(): string {
  const dict = Deno.env.get('SUPABASE_SECRET_KEYS');
  if (dict) {
    const key = (JSON.parse(dict) as Record<string, string>)['default'];
    if (key) return key;
  }
  return requireEnv('SUPABASE_SERVICE_ROLE_KEY');
}

// ───────────────────────── Formatting ─────────────────────────

const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const money = (cents: unknown) =>
  new Intl.NumberFormat('en-CA', { style: 'currency', currency: 'CAD' }).format(Number(cents ?? 0) / 100);

/** A plain YYYY-MM-DD as "December 14, 2026" (no time zone shift). */
function day(v: unknown): string {
  if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v)) return '';
  const [y, m, d] = v.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('en-CA', {
    timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric',
  });
}

/** Header-safe display name (no quotes, angle brackets or line breaks). */
const headerName = (v: unknown) => String(v ?? '').replace(/["<>\r\n]/g, '').trim().slice(0, 80) || 'JobOps';

const SERVICE: Record<string, string> = { standard: 'Standard clean', deep: 'Deep clean', move: 'Move in/out', other: 'Other' };
const WINDOW: Record<string, string> = { morning: 'morning', afternoon: 'afternoon', evening: 'evening', any: 'any time' };

function base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(bin);
}

// ───────────────────────── Templates ─────────────────────────

function layout(org: string, title: string, body: string, button?: { label: string; url: string }): string {
  const cta = button
    ? `<p style="margin:24px 0"><a href="${esc(button.url)}" style="background:#0F766E;color:#fff;padding:12px 20px;border-radius:8px;text-decoration:none;font-weight:600;display:inline-block">${esc(button.label)}</a></p>`
    : '';
  return `<!doctype html><html><body style="margin:0;background:#f4f5f7;font-family:-apple-system,Segoe UI,Roboto,Helvetica,Arial,sans-serif;color:#1f2933">
<div style="max-width:560px;margin:0 auto;padding:24px">
<div style="background:#fff;border-radius:12px;padding:28px">
<p style="margin:0 0 4px;color:#6b7280;font-size:13px">${esc(org)}</p>
<h1 style="margin:0 0 16px;font-size:20px">${esc(title)}</h1>
${body}${cta}
</div>
<p style="color:#9ca3af;font-size:12px;margin:16px 4px">Sent by ${esc(org)} with JobOps. Reply to this email to reach ${esc(org)}.
${button ? 'Sign in with this email address to open the link.' : ''}</p>
</div></body></html>`;
}

const p = (text: string) => `<p style="margin:0 0 12px;line-height:1.5">${text}</p>`;

function rows(pairs: [string, string][]): string {
  const cells = pairs
    .filter(([, v]) => v)
    .map(([k, v]) => `<tr><td style="padding:4px 12px 4px 0;color:#6b7280;vertical-align:top">${esc(k)}</td><td style="padding:4px 0">${esc(v)}</td></tr>`)
    .join('');
  return `<table style="border-collapse:collapse;margin:0 0 12px;font-size:14px">${cells}</table>`;
}

function linesTable(d: Record<string, unknown>): string {
  const lines = (d.lines as Line[] | undefined) ?? [];
  const body = lines
    .map((l) => `<tr><td style="padding:6px 0;border-bottom:1px solid #eee">${esc(l.description)}${Number(l.quantity) !== 1 ? ` × ${esc(l.quantity)}` : ''}</td><td style="padding:6px 0;border-bottom:1px solid #eee;text-align:right">${money(l.amount_cents)}</td></tr>`)
    .join('');
  const total = (label: string, cents: unknown, bold = false) =>
    `<tr><td style="padding:4px 0;${bold ? 'font-weight:700' : 'color:#6b7280'}">${label}</td><td style="padding:4px 0;text-align:right;${bold ? 'font-weight:700' : ''}">${money(cents)}</td></tr>`;
  return `<table style="width:100%;border-collapse:collapse;font-size:14px;margin:0 0 12px">${body}
${total('Subtotal', d.subtotal_cents)}${total('Tax', d.tax_cents)}${total('Total', d.total_cents, true)}</table>`;
}

function textLines(d: Record<string, unknown>): string {
  const lines = (d.lines as Line[] | undefined) ?? [];
  return [...lines.map((l) => `- ${l.description}: ${money(l.amount_cents)}`), `Total: ${money(d.total_cents)}`].join('\n');
}

function invoiceDocument(d: Record<string, unknown>): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Invoice ${esc(d.number)}</title></head>
<body style="font-family:Helvetica,Arial,sans-serif;color:#111;max-width:720px;margin:32px auto">
<h1 style="margin:0">${esc(d.org_name)}</h1>
${d.hst_number ? `<p style="margin:4px 0;color:#555">HST ${esc(d.hst_number)}</p>` : ''}
<h2>Invoice ${esc(d.number)}</h2>
${rows([['Bill to', String(d.to_name ?? '')], ['Issued', day(d.issue_date)], ['Due', day(d.due_date)]])}
${linesTable(d)}
${Number(d.paid_cents) > 0 ? rows([['Paid', money(d.paid_cents)], ['Balance due', money(Number(d.total_cents) - Number(d.paid_cents))]]) : ''}
${d.notes ? `<p>${esc(d.notes)}</p>` : ''}
</body></html>`;
}

function render(row: EmailRow, appUrl: string): Rendered {
  const d = row.payload;
  const org = String(d.org_name ?? 'JobOps');
  const link = appUrl + String(d.path ?? '/');
  const greet = d.to_name ? `Hi ${esc(String(d.to_name).split(' ')[0])},` : 'Hi,';

  switch (row.kind) {
    case 'request_new': {
      const what = d.request_kind === 'change' ? 'change request' : 'booking request';
      const subject = `New ${what} from ${d.from_name ?? 'a customer'}`;
      const details: [string, string][] = [
        ['From', String(d.from_name ?? '')],
        ['Service', d.request_kind === 'change' ? '' : SERVICE[String(d.service)] ?? ''],
        ['How often', d.frequency ? String(d.frequency) : d.request_kind === 'change' ? '' : 'One time'],
        ['Preferred', [day(d.preferred_date), d.time_window ? WINDOW[String(d.time_window)] : ''].filter(Boolean).join(', ')],
        ['Or', day(d.alternate_date)],
        ['Address', String(d.address ?? '')],
        ['Message', String(d.message ?? '')],
      ];
      return {
        subject,
        html: layout(org, subject, rows(details), { label: 'Open the request', url: link }),
        text: `${subject}\n\n${details.filter(([, v]) => v).map(([k, v]) => `${k}: ${v}`).join('\n')}\n\n${link}`,
      };
    }
    case 'request_answered': {
      const outcome = String(d.outcome);
      const subject = outcome === 'scheduled' ? `You're booked with ${org}`
        : outcome === 'quoted' ? `${org} is preparing a quote for you`
        : `About your request to ${org}`;
      const line = outcome === 'scheduled' ? 'Your request has been scheduled. You can see the visit in the app.'
        : outcome === 'quoted' ? 'We are preparing a quote for your request. You will get it by email shortly.'
        : 'Unfortunately we can’t take this request.';
      const response = d.response ? `<blockquote style="margin:0 0 12px;padding:8px 12px;border-left:3px solid #ddd;color:#374151">${esc(d.response)}</blockquote>` : '';
      return {
        subject,
        html: layout(org, subject, p(greet) + p(esc(line)) + response, { label: 'Open the app', url: link }),
        text: `${subject}\n\n${line}${d.response ? `\n\n"${d.response}"` : ''}\n\n${link}`,
      };
    }
    case 'quote_sent': {
      const subject = `Quote ${d.number} from ${org}`;
      const valid = day(d.valid_until);
      return {
        subject,
        html: layout(org, subject,
          p(greet) + p(`Here is your quote for ${money(d.total_cents)}${valid ? `, valid until ${esc(valid)}` : ''}.`)
            + linesTable(d) + (d.notes ? p(esc(d.notes)) : ''),
          { label: 'View and accept the quote', url: link }),
        text: `${subject}\n\n${textLines(d)}${valid ? `\nValid until ${valid}` : ''}\n\nView and accept: ${link}`,
      };
    }
    case 'invoice_sent': {
      const subject = `Invoice ${d.number} from ${org}`;
      const balance = Number(d.total_cents) - Number(d.paid_cents ?? 0);
      const due = day(d.due_date);
      const payOnline = d.pay_online === true;
      return {
        subject,
        html: layout(org, subject,
          p(greet) + p(`Your invoice for ${money(balance)} is ${due ? `due ${esc(due)}` : 'ready'}.${payOnline ? ' You can pay it online by card.' : ''}`)
            + linesTable(d) + (d.notes ? p(esc(d.notes)) : ''),
          { label: payOnline ? 'Pay online' : 'View the invoice', url: link }),
        text: `${subject}\n\n${textLines(d)}${due ? `\nDue ${due}` : ''}\n\n${payOnline ? 'Pay online' : 'View'}: ${link}`,
        attachments: [{ filename: `Invoice-${String(d.number).replace(/[^\w-]/g, '')}.html`, content: base64(invoiceDocument(d)) }],
      };
    }
    case 'job_reminder': {
      const subject = `Reminder: your cleaning with ${org} is tomorrow`;
      const details: [string, string][] = [['When', String(d.starts ?? '')], ['Where', String(d.address ?? '')]];
      return {
        subject,
        html: layout(org, subject, p(greet) + p('A reminder that your cleaning is tomorrow.') + rows(details),
          { label: 'View the visit', url: link }),
        text: `${subject}\n\nWhen: ${d.starts}\nWhere: ${d.address}\n\n${link}`,
      };
    }
  }
}

// ───────────────────────── Send ─────────────────────────

async function send(row: EmailRow, cfg: { apiKey: string; from: string; appUrl: string; testTo?: string }) {
  const r = render(row, cfg.appUrl);
  const to = cfg.testTo || row.to_email;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${cfg.apiKey}`,
      'Content-Type': 'application/json',
      'Idempotency-Key': row.id,
    },
    body: JSON.stringify({
      from: `${headerName(row.payload.org_name)} <${cfg.from}>`,
      to: [to],
      reply_to: row.payload.reply_to ? [String(row.payload.reply_to)] : undefined,
      subject: cfg.testTo ? `[test → ${row.to_email}] ${r.subject}` : r.subject,
      html: r.html,
      text: r.text,
      attachments: r.attachments,
      tags: [{ name: 'kind', value: row.kind }],
    }),
  });
  const body = await res.json().catch(() => ({}));
  return { ok: res.ok, status: res.status, id: (body as { id?: string }).id, error: res.ok ? null : JSON.stringify(body) };
}

Deno.serve(async () => {
  try {
    const admin = createClient(requireEnv('SUPABASE_URL'), secretKey(), {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const cfg = {
      apiKey: requireEnv('RESEND_API_KEY'),
      from: Deno.env.get('EMAIL_FROM') || 'onboarding@resend.dev',
      appUrl: requireEnv('APP_URL').replace(/\/+$/, ''),
      testTo: Deno.env.get('EMAIL_TEST_TO') || undefined,
    };
    let sent = 0;
    let failed = 0;
    let rateLimited = false;
    for (let i = 0; i < MAX_BATCHES && !rateLimited; i++) {
      const { data, error } = await admin.rpc('claim_emails', { p_max: BATCH });
      if (error) throw new Error(`claim_emails: ${error.message}`);
      const rows = (data ?? []) as EmailRow[];
      for (const row of rows) {
        let result: { ok: boolean; status?: number; id?: string; error: string | null };
        try {
          // After a 429 the rest of the batch is released as failed and retried by a later run.
          result = rateLimited ? { ok: false, error: 'rate limited; retry later' } : await send(row, cfg);
        } catch (e) {
          result = { ok: false, error: e instanceof Error ? e.message : String(e) };
        }
        if (result.status === 429) rateLimited = true;
        if (!result.ok) console.error(`[send-email] ${row.kind} ${row.id} failed:`, result.error);
        const { error: finishError } = await admin.rpc('finish_email', {
          p_id: row.id, p_ok: result.ok, p_provider_id: result.id ?? null, p_error: result.error,
        });
        if (finishError) console.error(`[send-email] finish_email ${row.id}:`, finishError.message);
        if (result.ok) sent++; else failed++;
        await new Promise((r) => setTimeout(r, GAP_MS));
      }
      if (rows.length < BATCH) break;
    }
    console.log(`[send-email] sent ${sent}, failed ${failed}`);
    return json({ sent, failed });
  } catch (e) {
    console.error('[send-email]', e);
    return json({ error: e instanceof Error ? e.message : String(e) }, 500);
  }
});
