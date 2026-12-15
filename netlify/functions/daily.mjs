// Netlify Scheduled Function, once a day: clears out old rate-limit rows, ended sessions and old codes.
import { tidyAuthTables } from '../../src/server/auth.js';

export default async () => {
  try { console.log('[daily] tidy-up', JSON.stringify(await tidyAuthTables())); } catch (e) { console.error('[daily] tidy-up failed', e); }
  return new Response('ok');
};

// 14:00 UTC = 9 AM Eastern in winter, 10 AM in summer.
export const config = { schedule: '0 14 * * *' };
