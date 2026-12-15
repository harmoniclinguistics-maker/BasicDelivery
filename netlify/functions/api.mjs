// Netlify Function: every /api/* request goes to the app's router.
import { handle } from '../../src/server/app.js';

export default (req, context) => handle(req, { ip: context?.ip });

export const config = { path: '/api/*' };
