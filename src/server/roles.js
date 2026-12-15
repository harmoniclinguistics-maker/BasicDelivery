// Who's who. The owner signs in with a number in OWNER_PHONES; drivers with one in DRIVER_PHONES
// (both comma-separated, any format: "(207) 555-0123, 2075550124"). The lists are read on every
// request, so taking a number out (and redeploying) shuts that login out at once. Everyone else is a
// customer.
import { normalizePhone } from './phone.js';

const list = v => String(v || '').split(',').map(s => normalizePhone(s)).filter(Boolean);
export const ownerPhones = () => list(process.env.OWNER_PHONES);
export const driverPhones = () => { const o = ownerPhones(); return list(process.env.DRIVER_PHONES).filter(p => !o.includes(p)); };
export const staffPhones = () => [...ownerPhones(), ...driverPhones()];
export function roleOf(phone) {
  return ownerPhones().includes(phone) ? 'owner' : driverPhones().includes(phone) ? 'driver' : 'customer';
}
