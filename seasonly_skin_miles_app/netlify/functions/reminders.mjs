// Runs every minute on published production deploys only. It has no public URL.
// Cron is UTC. Booking instants are absolute timestamps; Europe/Paris is applied
// when the booking is created (TZ), not here.
export default async () => {
  const base = process.env.URL || process.env.DEPLOY_PRIME_URL;
  const secret = process.env.CRON_SECRET || '';
  if (!base || !secret) return new Response('not configured', { status: 500 });
  const res = await fetch(`${base}/api/internal/reminders`, {
    method: 'POST',
    headers: { 'X-Cron-Secret': secret, 'X-Seasonly': '1' },
  });
  return new Response(await res.text(), { status: res.status });
};

export const config = { schedule: '* * * * *' };
