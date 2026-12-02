import './tz.js';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { db, gurbani, save, uid, makeRef, slugify, DATA_DIR, initDb, kv } from './db.js';
import { gurbaniQuery } from './gurbani.js';
import { sarblohPunjabiSource, sarblohTranslation } from './gurbaniTranslation.js';
import { surajPublishedTranslation, surajTranslation } from './surajTranslation.js';
import { SURAJ_TRANSLATION_LANGUAGES } from '../shared/surajParkash.js';
import { GURBANI_BOOKS, GURBANI_READING_BOOKS, GURBANI_DISPLAY, GURBANI_DISPLAY_LIMIT, SARBLOH_TRANSLATION_LANGUAGES, SARBLOH_TRANSLITERATION_SCRIPTS, isGurbaniReadingPage, isGurbaniShabadBook, isGurbaniShabadLine } from '../shared/gurbani.js';
import { initPush, pushPublicKey, addSubscription, notifyPhone, addAdminSubscription, removeAdminSubscription, adminDeviceCount, notifyAdmins, addPublicSubscription, notifyEveryone, everyoneCount } from './push.js';
import { GURPURAB_KINDS, isMonthly, topUpMonthlyDays } from './gurpurabs.js';
import { applyJantriDates, editJantriDay, refreshJantri } from './jantri.js';
import { checkPassword, hashPassword, passwordProblem, sessions } from './auth.js';
import { reversePlace, searchPlaces } from './geo.js';
import { MEDIA_KINDS, kindOfType, mediaRedirect, readLocal, removeMedia, storageName, storeLocal, uploadTarget, r2On } from './media.js';
import { posterAiOn, writePosterText } from './poster.js';
import { format, subDays, subMonths } from 'date-fns';

await initDb();
await initPush();
gurbani.prepare().catch((error) => console.error('[sewa] Gurbani database:', error.message));

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PORT = Number(process.env.PORT) || 5174;
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD || 'waheguru';
const SECRET = process.env.TOKEN_SECRET || db.meta.secret;
const TOKEN_TTL = 1000 * 60 * 60 * 12; // 12 hours
const auth = sessions(SECRET); // customer and team member logins

if (!process.env.ADMIN_PASSWORD) {
  console.warn('[sewa] ADMIN_PASSWORD not set — using default "waheguru". Set it before going live.');
}

if (db.settings.upiQrFile) {
  const old = path.join(DATA_DIR, 'uploads', db.settings.upiQrFile);
  if (fs.existsSync(old)) {
    const ext = path.extname(old).slice(1);
    await kv.set('upi-qr', { type: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, data: fs.readFileSync(old).toString('base64') });
  }
  delete db.settings.upiQrFile;
  await save();
}

const app = express();
const QR_PATH = '/api/admin/upi-qr';
const ABOUT_IMAGE_PATH = '/api/admin/about-image';
const GP_IMAGE_PATH = '/api/admin/gurpurab-images';
const DOC_PATH = '/api/team/documents/';
const TEAM_SIGNUP_PATH = '/api/auth/register-team';
// The Android / iOS app runs from its own origin and calls this API across origins; the website itself never needs this.
const APP_ORIGINS = new Set(['capacitor://localhost', 'https://localhost', 'http://localhost', 'ionic://localhost']);
app.use('/api', (req, res, next) => {
  const origin = req.headers.origin;
  if (origin && APP_ORIGINS.has(origin)) {
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Methods': 'GET,POST,PUT,PATCH,DELETE,OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Device',
      'Access-Control-Max-Age': '86400',
      Vary: 'Origin',
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
  }
  next();
});
const smallJson = express.json({ limit: '300kb' });
// Image uploads and team sign-ups get their own larger body limit.
const bigBody = (path) => path === QR_PATH || path === ABOUT_IMAGE_PATH || path === GP_IMAGE_PATH || path === TEAM_SIGNUP_PATH || path.startsWith(DOC_PATH);
app.use((req, res, next) => (bigBody(req.path) ? next() : smallJson(req, res, next)));


/* ---------------- helpers ---------------- */

class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}
const fail = (status, message) => {
  throw new HttpError(status, message);
};

const pad = (n) => String(n).padStart(2, '0');
const todayKey = () => {
  const d = new Date();
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const nowHHMM = () => {
  const d = new Date();
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`;
};
const addDaysKey = (days) => {
  const d = new Date();
  d.setDate(d.getDate() + days);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
};
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

const str = (v, max = 200) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const digits = (p) => String(p || '').replace(/\D/g, '');
const samePhone = (a, b) => {
  const x = digits(a);
  const y = digits(b);
  return x.length >= 7 && y.length >= 7 && x.slice(-10) === y.slice(-10);
};
const isActive = (b) => b.status === 'pending' || b.status === 'confirmed';
const phoneKey = (p) => digits(p).slice(-10);
const ownsBooking = (user, b) => b.userId === user.id || (!b.userId && samePhone(b.phone, user.phone));

// Team roles within a jatha.
const ROLES = { 'head-ragi': 'Head Ragi', 'side-ragi': 'Side Ragi', tabla: 'Tabla' };
// Documents a team member uploads to their profile.
const DOC_KINDS = { headPhoto: 'Jatha head photo', jathaPhoto: 'Jatha photo', aadhaar: 'Aadhaar card', bankProof: 'Bank passbook / cancelled cheque', upiQr: 'UPI QR code' };
// Documents a new team member must add when they sign up (the rest can follow from their profile).
const SIGNUP_DOCS_REQUIRED = ['aadhaar'];
// An uploaded document as a data: URL -> { type, data (base64) }.
function readDoc(dataUrl) {
  const match = /^data:(image\/(?:png|jpeg|webp)|application\/pdf);base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) fail(400, 'Please upload a photo (JPG, PNG, WebP) or a PDF.');
  if (Buffer.byteLength(match[2], 'base64') > 5 * 1024 * 1024) fail(400, 'File is too large (max 5 MB).');
  return { type: match[1], data: match[2] };
}

function readImage(dataUrl, maxMb) {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!match) fail(400, 'Please upload a PNG, JPG or WebP image.');
  if (Buffer.byteLength(match[2], 'base64') > maxMb * 1024 * 1024) fail(400, `Image is too large (max ${maxMb} MB).`);
  return { type: match[1], data: match[2] };
}

// A place picked on the map: { lat, lng, label }, or null.
function readLocation(v) {
  if (!v) return null;
  // An address typed by hand when the place can't be found on the map: no pin, just the text.
  if ((v.lat == null || v.lat === '') && (v.lng == null || v.lng === '')) {
    const label = str(v.label, 300);
    if (label.length < 5) fail(400, 'Please type the full address, or pick the place on the map.');
    return { label, manual: true };
  }
  const lat = Number(v.lat);
  const lng = Number(v.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180) fail(400, 'That map location is not valid. Please pick it again.');
  return { lat: Math.round(lat * 1e6) / 1e6, lng: Math.round(lng * 1e6) / 1e6, label: str(v.label, 300) };
}
// Bookings never block a time: several requests (and bookings) may share one. A time is only
// unavailable when the admin blocks it on purpose (blockedTimes) or blocks the whole date.
// The admin confirming (or accepting an offer) is not enough: the customer and the team see a booking as confirmed only
// once everyone assigned to it has accepted too. Until then it shows as pending to them.
const teamConfirmed = (b) => (b.assignees || []).length > 0 && b.assignees.every((a) => a.state === 'confirmed');
const shownStatus = (b) => (b.status === 'confirmed' && !teamConfirmed(b) ? 'pending' : b.status);
const isBooked = (b) => shownStatus(b) === 'confirmed' || b.status === 'completed';
// Bookings confirmed before this rule: their customer was already told, so remember that team (no second message).
for (const b of db.bookings) if (b.status === 'confirmed' && b.confirmedTeam === undefined && teamConfirmed(b)) b.confirmedTeam = b.assignees.map((a) => a.id).sort().join(',');

const publicSettings = () => {
  const { ...s } = db.settings;
  return s;
};

const sign = (payload) => crypto.createHmac('sha256', SECRET).update(payload).digest('hex');
const makeToken = () => {
  const exp = String(Date.now() + TOKEN_TTL);
  return `${exp}.${sign(exp)}`;
};
const verifyToken = (token) => {
  if (typeof token !== 'string') return false;
  const [exp, sig] = token.split('.');
  if (!exp || !sig || Number(exp) < Date.now()) return false;
  const expected = Buffer.from(sign(exp));
  const given = Buffer.from(sig);
  return expected.length === given.length && crypto.timingSafeEqual(expected, given);
};

const bearer = (req) => (req.headers.authorization || '').replace(/^Bearer\s+/i, '');
const requireAdmin = (req, _res, next) => {
  if (!verifyToken(bearer(req))) fail(401, 'Please log in again.');
  next();
};

// A customer or team member session; a changed password (new version) ends the old ones.
function sessionOf(req) {
  const s = auth.read(bearer(req));
  if (s?.role === 'user') {
    const user = db.users.find((u) => u.id === s.id);
    return user && (user.tokenVersion || 0) === s.version ? { role: 'user', user } : null;
  }
  if (s?.role === 'member') {
    const person = db.people.find((p) => p.id === s.id);
    return person && person.passwordHash && !person.pending && (person.tokenVersion || 0) === s.version ? { role: 'member', person } : null;
  }
  return null;
}
const requireUser = (req, _res, next) => {
  const s = sessionOf(req);
  if (s?.role !== 'user') fail(401, 'Please log in to continue.');
  req.user = s.user;
  next();
};
const requireMember = (req, _res, next) => {
  const s = sessionOf(req);
  if (s?.role !== 'member') fail(401, 'Please log in again.');
  req.person = s.person;
  next();
};

// Very small in-memory throttle for the login endpoint.
const attempts = new Map();
const throttle = (key, max = 10) => {
  const now = Date.now();
  const list = (attempts.get(key) || []).filter((t) => now - t < 15 * 60 * 1000);
  if (list.length >= max) fail(429, 'Too many attempts. Try again in a few minutes.');
  list.push(now);
  attempts.set(key, list);
};

// Bookings are fixed slots or a customer's own time ("custom").
const CUSTOM = 'custom';
const rangeOf = (b) => (b.slotTime || '').split('–').map((t) => t.trim());
const overlaps = (s1, e1, s2, e2) => s1 < e2 && s2 < e1; // HH:MM strings compare correctly
const blockedAt = (date, start, end) => (db.blockedTimes || []).find((t) => t.date === date && overlaps(start, end, t.start, t.end));

const customerView = (b) => ({
  ref: b.ref,
  serviceId: b.serviceId,
  serviceName: b.serviceName,
  categoryName: b.categoryName || '',
  date: b.date,
  slotId: b.slotId,
  slotLabel: b.slotLabel,
  slotTime: b.slotTime,
  name: b.name,
  address: b.address,
  notes: b.notes,
  status: shownStatus(b),
  cancelReason: b.cancelReason,
  cancelledBy: b.cancelledBy,
  cancelledAt: b.cancelledAt,
  createdAt: b.createdAt,
  emergency: !!b.emergency,
  paymentMethod: b.paymentMethod || '',
  paymentStatus: b.paymentStatus || 'unpaid',
  amount: b.amount ?? null,
  billNo: b.billNo || '',
  billedAt: b.billedAt || '',
  utr: b.utr || '',
  paidAt: b.paidAt || '',
  phone: b.phone,
  groupId: b.groupId || '',
  cancelRequest: b.cancelRequest || null,
  location: b.location || null,
  offer: b.offer || null,
  team: teamView(b),
});

// Who is doing the sewa, with where they are based (read from the team list, so edits show up).
const personOf = (id) => (db.people || []).find((p) => p.id === id);
const teamView = (b) =>
  (b.assignees || []).map((a) => ({ name: personOf(a.id)?.name || a.name, address: personOf(a.id)?.address || '', role: ROLES[personOf(a.id)?.role] || '' }));

/* Settling a member's bhet on a customer booking. UPI: the customer paid the admin, who pays the member their bhet less
 * the commission. Cash: the member keeps their whole bhet out of the cash and owes the admin the commission.
 * The commission is commissionRate % of each bhet, only on bills above commissionAbove. */
const settleMode = (b) => (b.paymentMethod === 'upi' || b.paymentMethod === 'cash' ? b.paymentMethod : '');
function dutyCommission(b, a) {
  const rate = Number(db.settings.commissionRate) || 0;
  return rate > 0 && (b.amount || 0) > (Number(db.settings.commissionAbove) || 0) ? Math.round(((a.pay || 0) * rate) / 100) : 0;
}
// What the admin pays (UPI) or receives (cash) for this person: fixed once settled.
const settleAmount = (b, a) => (a.settledAt ? a.settledAmount : settleMode(b) === 'cash' ? dutyCommission(b, a) : (a.pay || 0) - dutyCommission(b, a));
// The sewa is over for this person: they marked it done, or its day has passed.
const dutyOver = (b, a) => b.status !== 'cancelled' && (b.status === 'completed' || !!a.doneAt || b.date < todayKey());

// What a team member sees for a booking they are (or were) assigned to. Only their own pay is shown.
const dutyView = (b, person) => {
  const mine = (b.assignees || []).find((a) => a.id === person.id) || {};
  const commission = dutyCommission(b, mine);
  const payRequest = db.messages.findLast((m) => m.kind === 'pay-request' && m.bookingId === b.id && m.thread === threadOf('m', person.id));
  return {
    id: b.id,
    ref: b.ref,
    serviceName: b.serviceName,
    categoryName: b.categoryName || '',
    date: b.date,
    slotId: b.slotId,
    slotLabel: b.slotLabel,
    slotTime: b.slotTime,
    status: shownStatus(b),
    name: b.name,
    phone: b.phone,
    address: b.address,
    location: b.location || null,
    notes: b.notes,
    cancelReason: b.status === 'cancelled' ? b.cancelReason : '',
    with: teamView({ assignees: (b.assignees || []).filter((a) => a.id !== person.id) }).map((t) => (t.role ? `${t.name} (${t.role})` : t.name)),
    pay: mine.pay ?? null,
    paymentMethod: settleMode(b),
    commissionRate: commission ? Number(db.settings.commissionRate) : 0,
    commission: mine.settledAt && settleMode(b) === 'cash' ? mine.settledAmount : commission,
    net: mine.pay == null ? null : settleMode(b) === 'upi' ? settleAmount(b, mine) : mine.pay - commission, // what is theirs
    doneAt: mine.doneAt || '',
    over: dutyOver(b, mine),
    settledAt: mine.settledAt || '',
    state: mine.state || 'assigned',
    confirmedAt: mine.confirmedAt || '',
    cancelRequest: mine.cancelRequest || null,
    payRequest: payRequest?.status === 'pending' ? { amount: payRequest.amount, at: payRequest.at } : null,
  };
};

const readAmount = (value) => {
  const amount = Math.round(Number(value) || 0);
  if (amount <= 0 || amount > 10000000) fail(400, 'Please enter the amount in rupees.');
  return amount;
};

/* ---------------- public API ---------------- */

// Active categories that still contain at least one active sewa (what visitors can choose from).
const publicCategories = () => {
  const activeIds = new Set(db.services.filter((s) => s.active).map((s) => s.id));
  return (db.categories || [])
    .filter((c) => c.active)
    .map((c) => ({ ...c, serviceIds: c.serviceIds.filter((id) => activeIds.has(id)) }))
    .filter((c) => c.serviceIds.length);
};

// Who may be assigned to a booking: active people with a matching skill (sewa, in that category).
const canDo = (person, b) => person.active && (person.skills || []).some((k) => k.serviceId === b.serviceId && (!b.categoryId || k.categoryId === b.categoryId));

app.get('/api/public', async (_req, res) => {
  res.json({
    settings: publicSettings(),
    categories: publicCategories(),
    services: db.services.filter((s) => s.active),
    slots: db.slots,
    blockedDates: db.blockedDates,
    gurpurabs: upcomingGurpurabs().map(publicGurpurab),
    today: todayKey(),
    now: nowHHMM(),
  });
});

app.get('/api/availability', async (req, res) => {
  const from = str(req.query.from, 10);
  const to = str(req.query.to, 10);
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) fail(400, 'Invalid date range.');
  const booked = db.bookings
    .filter((b) => isBooked(b) && b.date >= from && b.date <= to)
    // Public on purpose: visitors can see what each slot is booked for and where.
    .map((b) => ({ date: b.date, slotId: b.slotId, time: b.slotTime, serviceId: b.serviceId, serviceName: b.serviceName, location: b.address }));
  const blockedTimes = (db.blockedTimes || []).filter((t) => t.date >= from && t.date <= to).map(({ date, start, end, label }) => ({ date, start, end, label }));
  res.json({ booked, blockedDates: db.blockedDates, blockedTimes, today: todayKey(), now: nowHHMM() });
});

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const shortDate = (d) => `${Number(d.slice(8))} ${MONTHS[Number(d.slice(5, 7)) - 1]}`;
const MAX_ITEMS = 20;

const rupee = (n) => `₹${Number(n).toLocaleString('en-IN')}`;
const readSubscription = (sub) => {
  const valid =
    typeof sub?.endpoint === 'string' && sub.endpoint.startsWith('https://') && sub.endpoint.length < 1000 && typeof sub.keys?.p256dh === 'string' && typeof sub.keys?.auth === 'string';
  if (!valid) fail(400, 'This browser sent an invalid notification subscription.');
  return sub;
};

// Tells the admin's devices about a customer action; tapping it opens /admin with that booking searched.
function tellAdmin(kind, title, body, search) {
  const url = search ? `/admin?q=${encodeURIComponent(search)}` : '/admin';
  notifyAdmins({ title, body, url, tag: `admin-${kind}-${search || Date.now()}` }).catch(() => {});
}
const range12 = (b) => rangeOf(b).map(to12).join(' – ');
// "Evening" for a fixed slot, the actual time for a custom one.
const slotName = (b) => (b.slotId === CUSTOM ? range12(b) : b.slotLabel);
// Always with the clock time, for the team: "Evening (6:00 PM – 9:00 PM)" or "7:30 PM – 9:00 PM".
const timeText = (b) => (b.slotId === CUSTOM ? range12(b) : `${b.slotLabel} (${range12(b)})`);
const slotText = (b) => `${b.serviceName}${b.categoryName ? ` (${b.categoryName})` : ''} · ${shortDate(b.date)}, ${slotName(b)}`;

// Sends a phone notification about a booking (if the customer allowed notifications). Never blocks the request.
function notifyBooking(b, kind) {
  const when = `${b.serviceName} · ${shortDate(b.date)}, ${slotName(b)}`;
  const pay = b.paymentMethod === 'cash' ? 'pay in cash on the day.' : b.paymentMethod === 'upi' ? 'tap to pay by UPI.' : 'tap to see your bill.';
  const messages = {
    confirmed: { title: 'Booking confirmed 🙏', body: `${when}${teamView(b).length ? ` with ${teamView(b).map((t) => t.name).join(', ')}` : ''}. Bill ${rupee(b.amount)} — ${pay}` },
    billUpdated: { title: 'Bill updated', body: `${when}: the amount is now ${rupee(b.amount)}.` },
    paid: { title: 'Payment received ✅', body: `${rupee(b.amount)} for ${when}. Waheguru Ji, thank you!` },
    cancelled: { title: 'Booking cancelled', body: `${when} was cancelled. Reason: ${b.cancelReason}` },
    requestApproved: { title: 'Cancellation approved', body: `${when} is now cancelled.` },
    requestRejected: { title: 'Cancellation not accepted', body: `${when} is still booked.${b.cancelRequest?.note ? ` “${b.cancelRequest.note}”` : ''}` },
    team: { title: 'Your sewa team 🙏', body: `${teamView(b).map((t) => t.name).join(', ')} will do ${when}.` },
  };
  notifyPhone(b.phone, { ...messages[kind], url: '/account', tag: `${b.ref}-${kind}` }).catch(() => {});
}

// Tells the customer once the booking is really confirmed (admin + whole team), and again if the team changes after that.
// Call before save(): it records which team the customer was told about.
function tellIfConfirmed(b) {
  if (b.status !== 'confirmed' || !teamConfirmed(b)) return;
  const team = b.assignees.map((a) => a.id).sort().join(',');
  if (b.confirmedTeam === team) return;
  const first = !b.confirmedTeam;
  b.confirmedTeam = team;
  notifyBooking(b, first ? 'confirmed' : 'team');
}

/* ---------- team member notifications ---------- */

function to12(hhmm) {
  const [h, m] = String(hhmm).split(':').map(Number);
  return `${h % 12 || 12}:${pad(m)} ${h < 12 ? 'AM' : 'PM'}`;
}
const slotStartOf = (b) => (b.slotTime || '').slice(0, 5);

// When the two reminders go out: on the day at 6 AM (or 8 PM the evening before for early
// slots, so it never lands after the 2-hour one) and 2 hours before the slot starts.
function reminderTimes(b) {
  const start = slotStartOf(b);
  if (!DATE_RE.test(b.date) || !TIME_RE.test(start)) return null;
  const startAt = new Date(`${b.date}T${start}:00`).getTime();
  const soon = startAt - 2 * 60 * 60 * 1000;
  let day = new Date(`${b.date}T06:00:00`).getTime();
  const evening = day >= soon;
  if (evening) day = new Date(`${b.date}T06:00:00`).getTime() - 10 * 60 * 60 * 1000; // 8 PM the day before
  return { start: startAt, soon, day, evening };
}

function notifyPerson(person, kind, b, extra = {}) {
  if (!person?.phone) return;
  const time = to12(slotStartOf(b));
  const when = timeText(b);
  const what = `${b.serviceName}${b.categoryName ? ` (${b.categoryName})` : ''}`;
  const at = `at ${b.address}`;
  const messages = {
    assigned: { title: 'New sewa duty 🙏', body: `${what} · ${shortDate(b.date)}, ${when} ${at}.` },
    unassigned: { title: 'Sewa duty removed', body: `You are no longer assigned to ${what} on ${shortDate(b.date)}, ${when}.` },
    cancelled: { title: 'Sewa cancelled', body: `${what} on ${shortDate(b.date)}, ${when} ${at} has been cancelled.` },
    day: { title: extra.evening ? 'Sewa tomorrow 🙏' : 'Sewa today 🙏', body: `${what} · ${when} ${at}. Customer: ${b.name}, ${b.phone}.` },
    soon: { title: `Sewa starts at ${time} ⏰`, body: `${what} ${at}. Customer: ${b.name}, ${b.phone}.` },
    pay: { title: 'Sewa bhet updated', body: `${what} on ${shortDate(b.date)}: you will get ${rupee(extra.pay || 0)}.` },
    paidOut: { title: 'Bhet sent 💰', body: `The admin sent you ${rupee(extra.amount || 0)} by UPI for ${what} on ${shortDate(b.date)}. Waheguru Ji 🙏` },
    commissionIn: { title: 'Commission received ✓', body: `The admin has your ${rupee(extra.amount || 0)} commission for ${what} on ${shortDate(b.date)} — thank you 🙏` },
    cancelApproved: { title: 'Duty cancellation approved', body: `You are no longer doing ${what} on ${shortDate(b.date)}, ${when}.` },
    cancelRejected: { title: 'Duty cancellation not accepted', body: `Please do ${what} on ${shortDate(b.date)}, ${when}.${extra.note ? ` “${extra.note}”` : ''}` },
  };
  notifyPhone(person.phone, { ...messages[kind], url: '/team', tag: `${b.ref}-${person.id}-${kind}` }).catch(() => {});
}

const remindedFor = (b, personId) => ((b.reminded ||= {})[personId] ||= {});

// The admin usually ticks people one at a time, so wait until the choice settles before notifying.
const TEAM_NOTIFY_DELAY = Number(process.env.TEAM_NOTIFY_DELAY_MS) || 30 * 1000;
const pendingTeam = new Map(); // booking id -> { before, timer }

function teamChanged(b, before) {
  const entry = pendingTeam.get(b.id) || { before };
  clearTimeout(entry.timer);
  entry.timer = setTimeout(() => flushTeam(b.id, entry.before).catch((e) => console.error('[sewa] Team notify failed:', e)), TEAM_NOTIFY_DELAY);
  pendingTeam.set(b.id, entry);
}

async function flushTeam(id, before) {
  pendingTeam.delete(id);
  const b = db.bookings.find((x) => x.id === id);
  if (!b || !isActive(b)) return;
  const now = (b.assignees || []).map((a) => a.id);
  const added = now.filter((x) => !before.includes(x));
  const removed = before.filter((x) => !now.includes(x));
  if (!added.length && !removed.length) return;
  const t = reminderTimes(b);
  for (const pid of added) {
    notifyPerson(personOf(pid), 'assigned', b);
    // The "new duty" message already has the time, so skip reminders that are already due.
    const done = remindedFor(b, pid);
    if (t && Date.now() >= t.day) done.day = true;
    if (t && Date.now() >= t.soon) done.soon = true;
  }
  for (const pid of removed) notifyPerson(personOf(pid), 'unassigned', b);
  tellIfConfirmed(b); // e.g. the one who hadn't accepted was taken off
  await save();
}

const notifyTeamCancelled = (b) => (b.assignees || []).forEach((a) => notifyPerson(personOf(a.id), 'cancelled', b));

async function sendReminders() {
  const now = Date.now();
  const today = todayKey();
  const tomorrow = addDaysKey(1);
  let changed = false;
  for (const b of db.bookings) {
    if (!isActive(b) || b.date < today || b.date > tomorrow || !(b.assignees || []).length || pendingTeam.has(b.id)) continue;
    const t = reminderTimes(b);
    if (!t || now >= t.start) continue;
    for (const a of b.assignees) {
      const person = personOf(a.id);
      if (!person?.phone) continue;
      const done = remindedFor(b, a.id);
      const kind = now >= t.soon ? 'soon' : now >= t.day ? 'day' : null;
      if (!kind || done[kind]) continue;
      done.day = true;
      if (kind === 'soon') done.soon = true;
      notifyPerson(person, kind, b, t);
      changed = true;
    }
  }
  // Their own kirtans: the same two reminders, or only the morning one for a whole day.
  for (const p of db.people) {
    if (!p.phone || p.active === false) continue;
    for (const k of p.busy || []) {
      if (k.date < today || k.date > tomorrow) continue;
      const t = k.start ? reminderTimes({ date: k.date, slotTime: k.start }) : { start: new Date(`${k.date}T23:59:00`).getTime(), soon: Infinity, day: new Date(`${k.date}T06:00:00`).getTime() };
      if (!t || now >= t.start) continue;
      const done = (k.reminded ||= {});
      const kind = now >= t.soon ? 'soon' : now >= t.day ? 'day' : null;
      if (!kind || done[kind]) continue;
      done.day = true;
      if (kind === 'soon') done.soon = true;
      const message =
        kind === 'soon'
          ? { title: `Your kirtan starts at ${to12(k.start)} ⏰`, body: `${k.place}${k.note ? ` · ${k.note}` : ''}` }
          : { title: t.evening ? 'Your kirtan tomorrow 🙏' : 'Your kirtan today 🙏', body: `${k.place} · ${busyTime(k)}${k.note ? ` · ${k.note}` : ''}` };
      notifyPhone(p.phone, { ...message, url: '/team', tag: `busy-${k.id}-${kind}` }).catch(() => {});
      changed = true;
    }
  }
  if (changed) await save();
}

const enabledPaymentMethods = () => [db.settings.upiEnabled && db.settings.upiId && 'upi', db.settings.cashEnabled && 'cash'].filter(Boolean);
// Customers pick UPI or cash; when no payment option is switched on, nothing is asked.
function readPaymentChoice(value) {
  const methods = enabledPaymentMethods();
  if (!methods.length) return '';
  if (!methods.includes(value)) fail(400, `Please choose how you would like to pay (${methods.map((m) => (m === 'upi' ? 'UPI' : 'cash')).join(' or ')}).`);
  return value;
}

/* Emergency kirtan: today can only be booked as an emergency, starting at least EMERGENCY_LEAD_MIN from now.
 * Other days book as usual. */
const EMERGENCY_LEAD_MIN = 120;
const toMinutes = (t) => Number(t.slice(0, 2)) * 60 + Number(t.slice(3));
const fromMinutes = (m) => `${pad(Math.floor(m / 60))}:${pad(m % 60)}`;
const emergencyEarliest = () => toMinutes(nowHHMM()) + EMERGENCY_LEAD_MIN;

// Checks one requested sewa/date/slot and returns what is needed to create it.
function readItem(item) {
  const service = db.services.find((s) => s.id === item?.serviceId && s.active);
  if (!service) fail(400, 'Please choose a sewa for every selected slot.');
  const date = str(item.date, 10);
  if (!DATE_RE.test(date)) fail(400, 'Please choose a valid date.');
  const custom = item.slotId === CUSTOM;
  let slot;
  if (custom) {
    if (db.settings.customTimeEnabled === false && date !== todayKey()) fail(400, 'Custom times are not available — please choose one of the time slots.');
    const start = str(item.start, 5);
    const end = str(item.end, 5);
    if (!TIME_RE.test(start) || !TIME_RE.test(end)) fail(400, 'Please enter a start and end time.');
    if (toMinutes(end) - toMinutes(start) < 30) fail(400, `${shortDate(date)}: the end time must be at least 30 minutes after the start.`);
    slot = { id: CUSTOM, label: 'Custom time', start, end };
  } else {
    slot = db.slots.find((s) => s.id === item.slotId);
    if (!slot) fail(400, 'Please choose a time slot.');
  }
  const label = `${shortDate(date)}, ${custom ? `${to12(slot.start)} – ${to12(slot.end)}` : slot.label}`;
  if (date < todayKey()) fail(400, `${label}: that date has already passed.`);
  if (date > addDaysKey(Number(db.settings.maxAdvanceDays) || 365)) fail(400, `${label}: that date is too far ahead to book yet.`);
  if (db.blockedDates.includes(date)) fail(409, `${shortDate(date)}: the jatha is not available on that date.`);
  if (!custom && service.allowedSlots?.length && !service.allowedSlots.includes(slot.id)) fail(400, `${label}: ${service.name} is not offered in this slot.`);
  const emergency = date === todayKey();
  if (emergency) {
    const earliest = emergencyEarliest();
    if (earliest >= 24 * 60) fail(400, `${label}: it's too late for an emergency kirtan today — please book for tomorrow.`);
    if (toMinutes(slot.start) < earliest) fail(400, `${label}: an emergency kirtan today must start at least 2 hours from now — the earliest is ${to12(fromMinutes(earliest))}.`);
  }
  if (blockedAt(date, slot.start, slot.end)) fail(409, `${label}: the jatha is not available at that time. Please remove it and pick another time.`);
  let category = null;
  const categories = publicCategories();
  if (categories.length) {
    category = categories.find((c) => c.id === item.categoryId);
    if (!category) fail(400, 'Please choose the type of kirtan (category) for every selected slot.');
    if (!category.serviceIds.includes(service.id)) fail(400, `${label}: ${service.name} is not available in ${category.name}.`);
  }
  return { service, category, date, slot, emergency };
}

// What a customer offers to pay (optional): from settings.offerMin rupees.
function readOffer(value, note) {
  if (value === undefined || value === null || value === '') return null;
  const amount = Math.round(Number(value) || 0);
  const min = Number(db.settings.offerMin) || 0;
  if (amount < min || amount > 10000000) fail(400, `Your offer must be at least ${rupee(min)}.`);
  return { amount, note: str(note, 300), status: 'pending', at: new Date().toISOString() };
}

// Accepts one slot ({ serviceId, date, slotId }) or several ({ items: [...] }) with one set of contact details.
// Booking needs a customer login; the booking is linked to that account and its mobile number.
app.post('/api/bookings', requireUser, async (req, res) => {
  const body = req.body || {};
  const requested = Array.isArray(body.items) ? body.items : [body];
  if (!requested.length) fail(400, 'Please choose at least one time slot.');
  if (requested.length > MAX_ITEMS) fail(400, `You can book up to ${MAX_ITEMS} slots at once.`);

  // Validate everything first so either all slots are booked or none are.
  const items = requested.map(readItem);
  // Different sewas may share a time (e.g. Kirtan Diwan and Aarti in one evening); the same one twice is a mistake.
  const seen = new Set();
  for (const it of items) {
    const key = [it.date, it.slot.start, it.slot.end, it.service.id, it.category?.id].join('|');
    if (seen.has(key)) fail(400, `${shortDate(it.date)}: ${it.service.name} is selected twice for the same time.`);
    seen.add(key);
  }

  const user = req.user;
  const name = str(body.name, 80) || user.name;
  const phone = user.phone;
  const email = str(body.email, 120);
  const address = str(body.address, 300);
  const notes = str(body.notes, 600);
  const location = readLocation(body.location);
  const offer = readOffer(body.offer, body.offerNote);
  const paymentMethod = readPaymentChoice(body.paymentMethod);
  if (name.length < 2) fail(400, 'Please enter your name.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Please enter a valid email or leave it empty.');
  if (address.length < 5) fail(400, 'Please enter the venue address.');

  const groupId = items.length > 1 ? `G-${uid().slice(0, 8).toUpperCase()}` : '';
  const createdAt = new Date().toISOString();
  const created = [];
  for (const { service, category, date, slot, emergency } of items) {
    const booking = {
      id: uid(),
      ref: makeRef(),
      groupId,
      userId: user.id,
      serviceId: service.id,
      serviceName: service.name,
      categoryId: category?.id || '',
      categoryName: category?.name || '',
      assignees: [], // [{ id, name }] — filled in by the admin; names are kept even if the person is removed later
      date,
      slotId: slot.id,
      slotLabel: slot.label,
      slotTime: `${slot.start} – ${slot.end}`,
      emergency, // same-day booking, at least 2 hours ahead
      name,
      phone,
      email,
      address,
      location, // { lat, lng, label } picked on the map, so the closest team member can be found
      notes,
      offer: offer && { ...offer }, // { amount, note, status: pending | accepted | countered | declined }
      paymentMethod, // the customer's choice; replaced by the actual method when payment is recorded
      paymentStatus: 'unpaid',
      amount: null,
      billNo: '',
      billedAt: '',
      utr: '',
      paidAt: '',
      paymentNote: '',
      status: 'pending',
      createdAt,
      cancelReason: '',
      cancelledBy: '',
      cancelledAt: '',
    };
    db.bookings.push(booking); // pushed before the next makeRef() so refs stay unique
    created.push(booking);
  }
  if (email && !user.email) user.email = email;
  if (offer) {
    const list = created.map((b) => b.ref).join(', ');
    postMessage(threadOf('u', user.id), 'user', { kind: 'offer', text: `I would like to offer ${rupee(offer.amount)}${created.length > 1 ? ' for each booking' : ''} (${list}).${offer.note ? ` ${offer.note}` : ''}`, bookingId: created[0].id, bookingIds: created.map((b) => b.id), bookingRef: created[0].ref, amount: offer.amount });
  }
  await save();
  const views = created.map(customerView).sort((a, b) => (a.date + a.slotTime).localeCompare(b.date + b.slotTime));
  const offered = offer ? ` · Offer ${rupee(offer.amount)}` : '';
  if (created.some((b) => b.emergency)) {
    const urgent = created.filter((b) => b.emergency);
    tellAdmin('new', '🚨 Emergency kirtan request — today', `${name} · ${urgent.map(slotText).join('; ')} · ${address}${offered}`, urgent[0].ref);
  } else if (created.length === 1) {
    tellAdmin('new', 'New booking request 🙏', `${name} · ${slotText(created[0])} · ${address}${offered}`, created[0].ref);
  } else {
    const list = views.slice(0, 3).map(slotText).join('; ') + (views.length > 3 ? ` +${views.length - 3} more` : '');
    tellAdmin('new', `New booking request: ${created.length} slots 🙏`, `${name} · ${list}`, groupId);
  }
  res.status(201).json({ booking: views[0], bookings: views });
});

// A booking of the logged-in customer, by its booking ID.
const findOwnBooking = (req, ref = req.body?.ref) => {
  const booking = db.bookings.find((b) => b.ref === str(ref, 20).toUpperCase());
  if (!booking || !ownsBooking(req.user, booking)) fail(404, 'No booking found with that ID in your account.');
  return booking;
};

// Upcoming first (soonest at top), then past ones (most recent first).
const byDate = (today) => (a, b) => {
  const ua = a.date >= today;
  const ub = b.date >= today;
  if (ua !== ub) return ua ? -1 : 1;
  return ua ? (a.date + a.slotTime).localeCompare(b.date + b.slotTime) : (b.date + b.slotTime).localeCompare(a.date + a.slotTime);
};

app.post('/api/bookings/payment-method', requireUser, async (req, res) => {
  const booking = findOwnBooking(req);
  if (booking.status === 'cancelled') fail(400, 'This booking is cancelled.');
  if (booking.paymentStatus === 'paid') fail(400, 'Payment for this booking is already received.');
  if (booking.paymentStatus === 'submitted') fail(400, 'Your UPI payment is already waiting for verification.');
  booking.paymentMethod = readPaymentChoice(req.body.method);
  await save();
  tellAdmin('method', 'Payment method changed', `${booking.name} will now pay by ${booking.paymentMethod === 'upi' ? 'UPI' : 'cash'} · ${slotText(booking)}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

app.post('/api/bookings/payment', requireUser, async (req, res) => {
  const booking = findOwnBooking(req);
  if (booking.status !== 'confirmed' && booking.status !== 'completed') fail(400, 'Payment opens once the jatha confirms your booking.');
  if (!booking.amount) fail(400, 'The bill for this booking is not ready yet.');
  if (booking.paymentStatus === 'paid') fail(400, 'Payment for this booking is already received.');
  const utr = str(req.body.utr, 40).replace(/\s/g, '');
  if (!/^[A-Za-z0-9]{6,40}$/.test(utr)) fail(400, 'Please enter the UPI transaction ID / UTR shown in your payment app.');
  Object.assign(booking, { paymentMethod: 'upi', paymentStatus: 'submitted', utr, paymentSubmittedAt: new Date().toISOString() });
  await save();
  tellAdmin('paid', 'UPI payment to verify 💰', `${booking.name} paid ${rupee(booking.amount)} · UTR ${utr} · ${slotText(booking)}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

let qrCache; // { type, data } — loaded once, refreshed on upload
const loadQr = async () => (qrCache ??= (await kv.get('upi-qr')) || null);

app.get('/api/upi-qr', async (_req, res) => {
  const qr = await loadQr();
  if (!qr) fail(404, 'No QR uploaded.');
  res.set('Cache-Control', 'public, max-age=86400').type(qr.type).send(Buffer.from(qr.data, 'base64'));
});

app.get('/api/about-image/:id', async (req, res) => {
  const { id } = req.params;
  if (!/^[a-f0-9]{16}$/.test(id)) fail(404, 'Photo not found.');
  const image = await kv.get(`about-image-${id}`);
  if (!image) fail(404, 'Photo not found.');
  res.set('Cache-Control', 'public, max-age=86400, immutable')
    .set('X-Content-Type-Options', 'nosniff')
    .type(image.type).send(Buffer.from(image.data, 'base64'));
});

app.get('/api/push/key', async (_req, res) => {
  res.json({ publicKey: pushPublicKey() });
});

// A logged-in customer or team member: notifications go to their account's mobile number.
app.post('/api/push/subscribe', async (req, res) => {
  throttle(`push:${req.ip}`, 30);
  const s = sessionOf(req);
  if (!s) fail(401, 'Please log in to turn on notifications.');
  const phone = s.role === 'user' ? s.user.phone : s.person.phone;
  if (!phone) fail(400, 'Your account has no mobile number.');
  await addSubscription(phone, readSubscription(req.body?.subscription));
  res.json({ ok: true });
});

// Images are kept apart from the main record (it is loaded on every request) and never change, so cache them for long.
app.get('/api/gurpurab-images/:id', async (req, res) => {
  if (!/^[a-f0-9]{16}$/.test(req.params.id)) fail(404, 'Not found.');
  const img = await kv.get(`gp-img-${req.params.id}`);
  if (!img) fail(404, 'Not found.');
  res.set('Cache-Control', 'public, max-age=31536000, immutable').type(img.type).send(Buffer.from(img.data, 'base64'));
});

app.post('/api/push/subscribe-public', async (req, res) => {
  throttle(`push:${req.ip}`, 30);
  await addPublicSubscription(readSubscription(req.body?.subscription));
  res.json({ ok: true });
});

app.get('/api/health', async (_req, res) => {
  res.json({ ok: true, uptime: Math.round(process.uptime()) });
});

const playlistsPath = '/api/gurbani/playlists';

app.use(playlistsPath, (req, res, next) => {
  res.set('Cache-Control', 'private, no-store');
  const session = sessionOf(req);
  if (!session) fail(401, 'Log in to use your Gurbani playlists.');
  req.playlistOwner = session.role === 'member' ? `m:${session.person.id}` : `u:${session.user.id}`;
  next();
});

const playlistView = ({ id, name, angs, shabads = [] }) => ({ id, name, angs, shabads });
const ownedPlaylists = (req) => db.gurbaniPlaylists.filter((folder) => folder.owner === req.playlistOwner);

function readPlaylistName(value) {
  const name = typeof value === 'string' ? value.trim().normalize() : '';
  if (!name || name.length > 80) fail(400, 'Enter a folder name of up to 80 characters.');
  return name;
}

function playlistNamed(req, name) {
  return ownedPlaylists(req).find((folder) => folder.name.toLowerCase() === name.toLowerCase());
}

function requestedPlaylist(req) {
  const folder = ownedPlaylists(req).find(({ id }) => id === req.params.id);
  if (!folder) fail(404, 'Playlist folder not found.');
  return folder;
}

function readPlaylistAng(book, ang) {
  if (!isGurbaniReadingPage(book, ang)) fail(400, 'Choose a valid book and reading page.');
  return { book, ang };
}

const containsAng = (folder, entry) => folder.angs.some(({ book, ang }) => book === entry.book && ang === entry.ang);

async function readPlaylistShabad(book, shabadId, id) {
  if (!isGurbaniShabadLine(book, shabadId, id)) fail(400, 'Choose a valid shabad line.');
  const line = await gurbani.shabadLine(book, shabadId, id);
  if (!line) fail(404, 'Shabad line not found.');
  return line;
}

function addPlaylistShabad(folder, line) {
  const shabads = folder.shabads ||= [];
  if (!shabads.some(({ book, id }) => book === line.book && id === line.id)) shabads.push(line);
}

app.get(playlistsPath, (req, res) => {
  res.json({ folders: ownedPlaylists(req).map(playlistView) });
});

app.post(playlistsPath, async (req, res) => {
  const name = readPlaylistName(req.body?.name);
  const { entry } = req.body;
  const shabad = entry?.shabadId !== undefined ? await readPlaylistShabad(entry.book, entry.shabadId, entry.id) : null;
  const ang = !shabad && entry !== undefined ? readPlaylistAng(entry?.book, entry?.ang) : null;
  let folder = playlistNamed(req, name);
  const created = !folder;
  if (!folder) {
    folder = { id: uid(), owner: req.playlistOwner, name, angs: [] };
    db.gurbaniPlaylists.push(folder);
  }
  if (shabad) addPlaylistShabad(folder, shabad);
  if (ang && !containsAng(folder, ang)) folder.angs.push(ang);
  await save();
  res.status(created ? 201 : 200).json({ folder: playlistView(folder) });
});

app.patch(`${playlistsPath}/:id`, async (req, res) => {
  const folder = requestedPlaylist(req);
  const name = readPlaylistName(req.body?.name);
  const duplicate = playlistNamed(req, name);
  if (duplicate && duplicate !== folder) fail(409, 'You already have a folder with that name.');
  folder.name = name;
  await save();
  res.json({ folder: playlistView(folder) });
});

app.delete(`${playlistsPath}/:id`, async (req, res) => {
  const folder = requestedPlaylist(req);
  db.gurbaniPlaylists = db.gurbaniPlaylists.filter((entry) => entry !== folder);
  await save();
  res.json({ ok: true });
});

app.put(`${playlistsPath}/:id/shabads/:book/:shabadId/:lineId`, async (req, res) => {
  requestedPlaylist(req);
  const { book, shabadId, lineId } = req.params;
  const line = await readPlaylistShabad(book, shabadId, lineId);
  const folder = requestedPlaylist(req);
  addPlaylistShabad(folder, line);
  await save();
  res.json({ folder: playlistView(folder) });
});

app.delete(`${playlistsPath}/:id/shabads/:book/:shabadId/:lineId`, async (req, res) => {
  const folder = requestedPlaylist(req);
  const { book, shabadId, lineId } = req.params;
  folder.shabads = (folder.shabads || []).filter((entry) => entry.book !== book || entry.shabadId !== shabadId || entry.id !== lineId);
  await save();
  res.json({ folder: playlistView(folder) });
});

app.put(`${playlistsPath}/:id/angs/:book/:ang`, async (req, res) => {
  const folder = requestedPlaylist(req);
  const { book, ang } = req.params;
  const entry = readPlaylistAng(book, /^[1-9]\d{0,3}$/.test(ang) ? Number(ang) : NaN);
  if (!containsAng(folder, entry)) folder.angs.push(entry);
  await save();
  res.json({ folder: playlistView(folder) });
});

app.delete(`${playlistsPath}/:id/angs/:book/:ang`, async (req, res) => {
  const folder = requestedPlaylist(req);
  const { book, ang } = req.params;
  folder.angs = folder.angs.filter((entry) => entry.book !== book || String(entry.ang) !== ang);
  await save();
  res.json({ folder: playlistView(folder) });
});

app.get('/api/gurbani/search', async (req, res) => {
  const { q, page = '1', book = 'sggs' } = req.query;
  if (typeof q !== 'string' || q.length > 160) fail(400, 'Enter up to 160 characters of Gurbani.');
  const query = gurbaniQuery(q);
  if (!query) fail(400, 'Enter Gurbani in Gurmukhi or Romanized Punjabi.');
  if (typeof page !== 'string' || !/^[1-9][0-9]{0,2}$/.test(page)) fail(400, 'Invalid search page.');
  if (book !== 'all' && !isGurbaniShabadBook(book)) fail(400, 'Choose a valid book.');
  // Older app builds use v=2 and only know how to open SGGS and Dasam results.
  const results = await gurbani.search(query, Number(page), book, { includeVaaran: req.query.v !== '2' });
  res.set('Cache-Control', 'public, max-age=300');
  res.json(results);
});

app.get('/api/gurbani/shabads/:id', async (req, res) => {
  const { book = 'sggs' } = req.query;
  if (!/^[a-z0-9]{3}$/i.test(req.params.id)) fail(404, 'Shabad not found.');
  if (!isGurbaniShabadBook(book)) fail(404, 'Book not found.');
  const shabad = await gurbani.shabad(req.params.id, book);
  if (!shabad) fail(404, 'Shabad not found.');
  res.set('Cache-Control', 'public, max-age=86400');
  res.json(shabad);
});

app.get('/api/gurbani/paaths', async (_req, res) => {
  const paaths = await gurbani.paaths();
  res.set('Cache-Control', 'public, max-age=86400').json({ paaths });
});

app.get('/api/gurbani/paaths/:id', async (req, res) => {
  if (!/^[1-9]\d{0,3}$/.test(req.params.id)) fail(404, 'Paath not found.');
  const paath = await gurbani.paath(Number(req.params.id), req.query.reading === '1');
  if (!paath) fail(404, 'Paath not found.');
  res.set('Cache-Control', 'public, max-age=86400').json(paath);
});

app.get('/api/gurbani/angs/:ang', async (req, res) => {
  const { book = 'sggs' } = req.query;
  const ang = /^[1-9]\d{0,3}$/.test(req.params.ang) ? Number(req.params.ang) : NaN;
  if (!isGurbaniReadingPage(book, ang)) fail(404, book === 'sarbloh' ? 'Panna not found.' : 'Ang not found.');
  const lines = await gurbani.ang(ang, book);
  if (!lines.length) fail(404, 'Ang not found.');
  const sources = book === 'sarbloh' && {
    pa: sarblohPunjabiSource(ang, await gurbani.chapters(book)),
    en: { url: 'https://www.kamalroop.com/sarbloh-granth-sahib', label: 'Dr. Kamalroop Singh’s English translation project' },
  };
  res.set('Cache-Control', 'public, max-age=86400').json({
    ang, lines: lines.map(({ text }) => text),
    ...(sources && { sources }),
    ...(req.query.reading === '1' && Object.hasOwn(GURBANI_BOOKS, book) && { lineIds: lines.map(({ id }) => id) }),
  });
});

app.get('/api/gurbani/sarbloh/:panna/transliteration/:script', async (req, res) => {
  const { panna, script } = req.params;
  const page = /^[1-9]\d{0,3}$/.test(panna) ? Number(panna) : NaN;
  if (!isGurbaniReadingPage('sarbloh', page)) fail(404, 'Panna not found.');
  if (!SARBLOH_TRANSLITERATION_SCRIPTS.includes(script)) fail(404, 'Reading script not found.');
  const entries = await gurbani.sarblohTransliteration(page, script);
  if (!entries) fail(404, 'Transliteration not found.');
  res.set('Cache-Control', 'public, max-age=86400').json({ entries });
});

async function sendSarblohTranslation(req, res) {
  const { panna, language } = req.params;
  const page = /^[1-9]\d{0,3}$/.test(panna) ? Number(panna) : NaN;
  if (!isGurbaniReadingPage('sarbloh', page)) fail(404, 'Panna not found.');
  if (!SARBLOH_TRANSLATION_LANGUAGES.includes(language)) fail(404, 'Reading language not found.');
  const lines = (await gurbani.ang(page, 'sarbloh')).map(({ text }) => text);
  const result = await sarblohTranslation({ panna: page, language, lines, create: req.method === 'POST' });
  res.set('Cache-Control', 'no-store').json(result);
}

app.route('/api/gurbani/sarbloh/:panna/translation/:language')
  .get(sendSarblohTranslation)
  .post(sendSarblohTranslation);

app.post('/api/gurbani/reading-display', async (req, res) => {
  const { ids, languages } = req.body || {};
  if (!Array.isArray(ids) || !ids.length || ids.length > GURBANI_DISPLAY_LIMIT ||
      ids.some((id) => typeof id !== 'string' || !/^[a-z0-9]{4}$/i.test(id))) fail(400, 'Choose valid Gurbani lines.');
  if (!Array.isArray(languages) || !languages.length || languages.length > Object.keys(GURBANI_DISPLAY).length ||
      languages.some((id) => typeof id !== 'string' || !Object.hasOwn(GURBANI_DISPLAY, id))) fail(400, 'Choose supported reading languages.');
  res.json(await gurbani.readingDisplay(new Set(ids), new Set(languages)));
});

app.get('/api/gurbani/books/:book/chapters', async (req, res) => {
  const { book } = req.params;
  if (!Object.hasOwn(GURBANI_READING_BOOKS, book)) fail(404, 'Book not found.');
  const chapters = await gurbani.chapters(book);
  res.set('Cache-Control', 'public, max-age=86400').json({ chapters });
});

app.get('/api/gurbani/suraj-parkash/:volume/:panna', async (req, res) => {
  const { volume, panna } = req.params;
  if (!/^[1-9][0-9]{0,3}$/.test(panna)) fail(404, 'Panna not found.');
  const data = await gurbani.surajPanna(volume, Number(panna));
  if (!data) fail(404, 'Suraj Parkash volume or panna not found.');
  const chapter = surajChapterNumber(data);
  const sources = Object.fromEntries(SURAJ_TRANSLATION_LANGUAGES.map((language) => [
    language, surajPublishedTranslation(volume, chapter, language),
  ]));
  res.set('Cache-Control', 'public, max-age=86400').json({ ...data, sources });
});

function surajChapterNumber({ panna, chapters }) {
  return chapters.findLastIndex(({ ang }) => ang <= panna) + 1;
}

async function sendSurajTranslation(req, res) {
  const { volume, panna, language } = req.params;
  if (!SURAJ_TRANSLATION_LANGUAGES.includes(language)) fail(404, 'Reading language not found.');
  if (!/^[1-9][0-9]{0,3}$/.test(panna)) fail(404, 'Panna not found.');
  const page = await gurbani.surajPanna(volume, Number(panna));
  if (!page) fail(404, 'Suraj Parkash volume or panna not found.');
  const translation = await surajTranslation({ volume, panna: page.panna, language, lines: page.lines, create: req.method === 'POST' });
  const chapter = surajChapterNumber(page);
  const source = surajPublishedTranslation(volume, chapter, language);
  res.set('Cache-Control', 'no-store').json({ ...translation, source });
}

app.route('/api/gurbani/suraj-parkash/:volume/:panna/translation/:language')
  .get(sendSurajTranslation)
  .post(sendSurajTranslation);

// Customers can only ask to cancel; the admin approves or rejects the request.
app.post('/api/bookings/cancel-request', requireUser, async (req, res) => {
  const booking = findOwnBooking(req);
  if (!isActive(booking)) fail(400, `This booking is already ${booking.status}.`);
  if (booking.date < todayKey()) fail(400, 'Past bookings cannot be cancelled.');
  if (booking.cancelRequest?.status === 'pending') fail(400, 'A cancellation request is already waiting for approval.');
  const reason = str(req.body.reason, 500);
  if (reason.length < 3) fail(400, 'Please tell us the reason for cancelling.');
  booking.cancelRequest = { status: 'pending', reason, at: new Date().toISOString(), note: '' };
  await save();
  tellAdmin('cancel', 'Cancellation requested', `${booking.name} · ${slotText(booking)}. Reason: ${reason}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

app.post('/api/bookings/cancel-request/withdraw', requireUser, async (req, res) => {
  const booking = findOwnBooking(req);
  if (booking.cancelRequest?.status !== 'pending') fail(400, 'There is no pending cancellation request.');
  booking.cancelRequest = null;
  await save();
  tellAdmin('withdraw', 'Cancellation request withdrawn', `${booking.name} wants to keep ${slotText(booking)}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

/* ---------------- chat (admin ↔ customer, admin ↔ team member) ---------------- */

const threadOf = (kind, id) => `${kind}:${id}`; // "u:<user id>" or "m:<team member id>"
function threadRecord(id) {
  let t = db.threads.find((x) => x.id === id);
  if (!t) db.threads.push((t = { id, adminReadAt: '', otherReadAt: '', lastAt: '' }));
  return t;
}
// kind: text | offer (customer's price offer) | pay-request (team member asks for more bhet) | system
function postMessage(thread, from, fields) {
  const m = { id: uid(), thread, from, kind: 'text', text: '', at: new Date().toISOString(), ...fields };
  db.messages.push(m);
  const t = threadRecord(thread);
  t.lastAt = m.at;
  if (from === 'admin') t.adminReadAt = m.at;
  else t.otherReadAt = m.at;
  return m;
}
// side "admin" counts the customer's / member's messages, side "other" counts the admin's.
function unreadIn(thread, side) {
  const t = db.threads.find((x) => x.id === thread);
  const since = (side === 'admin' ? t?.adminReadAt : t?.otherReadAt) || '';
  return db.messages.filter((m) => m.thread === thread && (side === 'admin') === (m.from !== 'admin') && m.at > since).length;
}
function markRead(thread, side) {
  if (!db.messages.some((m) => m.thread === thread)) return false;
  const t = threadRecord(thread);
  const last = t.lastAt || new Date().toISOString();
  const key = side === 'admin' ? 'adminReadAt' : 'otherReadAt';
  if (t[key] >= last) return false;
  t[key] = last;
  return true;
}
const messagesOf = (thread) => db.messages.filter((m) => m.thread === thread).slice(-300);
function readChatText(body) {
  const text = str(body?.text, 1000);
  if (!text) fail(400, 'Type a message first.');
  return text;
}
// The admin's devices hear about every customer / team message; the person hears about the admin's replies.
function alertAdmin(title, body, url, tag) {
  notifyAdmins({ title, body, url, tag }).catch(() => {});
}
function chatAlert(thread, m) {
  const [kind, id] = thread.split(':');
  const who = kind === 'u' ? db.users.find((u) => u.id === id) : personOf(id);
  if (!who) return;
  if (m.from === 'admin') {
    notifyPhone(who.phone, { title: '💬 Message from the jatha', body: m.text, url: kind === 'u' ? '/account?chat=1' : '/team?chat=1', tag: `chat-${thread}` }).catch(() => {});
  } else {
    alertAdmin(`💬 ${who.name}${kind === 'm' ? ' (team)' : ''}`, m.text, `/admin?chat=${encodeURIComponent(thread)}`, `chat-${thread}`);
  }
}

/* ---------------- logins: customers ("user") and team members ("member") ---------------- */

const userView = (u) => ({ id: u.id, name: u.name, phone: u.phone, email: u.email || '', location: u.location || null, createdAt: u.createdAt });
function readPhone(v) {
  const d = digits(v);
  if (d.length < 10 || d.length > 15) fail(400, 'Please enter your 10-digit mobile number.');
  return d;
}
function readPassword(v) {
  const problem = passwordProblem(v);
  if (problem) fail(400, problem);
  return String(v);
}

app.post('/api/auth/register', async (req, res) => {
  throttle(`register:${req.ip}`, 10);
  const name = str(req.body?.name, 80);
  const phone = readPhone(req.body?.phone);
  const password = readPassword(req.body?.password);
  if (name.length < 2) fail(400, 'Please enter your name.');
  if (db.users.some((u) => samePhone(u.phone, phone))) fail(409, 'An account with this mobile number already exists. Please log in.');
  const user = { id: uid(), name, phone, email: '', location: null, tokenVersion: 0, passwordHash: await hashPassword(password), createdAt: new Date().toISOString() };
  db.users.push(user);
  await save();
  alertAdmin('New sangat account', `${name} · ${phone}`, '/admin?tab=customers', `user-${user.id}`);
  res.status(201).json({ token: auth.make('user', user.id, 0), role: 'user', name: user.name });
});

// Team members sign up themselves, with their documents; the account waits (inactive) until the admin approves it.
app.post(TEAM_SIGNUP_PATH, express.json({ limit: '30mb' }), async (req, res) => {
  throttle(`register:${req.ip}`, 10);
  const name = str(req.body?.name, 80);
  const phone = readPhone(req.body?.phone);
  const password = readPassword(req.body?.password);
  if (name.length < 2) fail(400, 'Please enter your name.');
  // The types of kirtan they do become their skills (every sewa in each); the admin sets their role when approving.
  const kinds = publicCategories();
  const chosen = kinds.filter((c) => (Array.isArray(req.body?.categoryIds) ? req.body.categoryIds : []).includes(c.id));
  if (kinds.length && !chosen.length) fail(400, 'Please choose the type of kirtan you do.');
  const existing = db.people.find((p) => samePhone(p.phone, phone));
  if (existing?.pending) fail(403, 'You have already signed up with this number. Your account is being verified by the admin.');
  if (existing?.passwordHash) fail(409, 'A team account with this mobile number already exists. Please log in.');
  if (existing) fail(409, 'This number is already on the team list. Ask the admin for your password.');
  const location = readLocation(req.body?.location);
  if (!location) fail(400, 'Please pick where you are based on the map.');
  const given = req.body?.docs && typeof req.body.docs === 'object' ? req.body.docs : {};
  const missing = SIGNUP_DOCS_REQUIRED.filter((k) => !given[k]?.dataUrl);
  if (missing.length) fail(400, `Please add your ${missing.map((k) => DOC_KINDS[k]).join(', ')}.`);
  const files = Object.keys(DOC_KINDS)
    .filter((k) => given[k]?.dataUrl)
    .map((kind) => ({ kind, id: uid(), name: str(given[kind].name, 120), ...readDoc(given[kind].dataUrl) }));
  const now = new Date().toISOString();
  const person = {
    id: uid(),
    name,
    phone,
    address: location.label,
    location,
    role: '',
    defaultPay: null,
    skills: chosen.flatMap((c) => c.serviceIds.map((serviceId) => ({ categoryId: c.id, serviceId }))),
    active: false,
    pending: true,
    docs: Object.fromEntries(files.map((f) => [f.kind, { id: f.id, type: f.type, name: f.name, at: now }])),
    tokenVersion: 0,
    passwordHash: await hashPassword(password),
    createdAt: now,
  };
  await Promise.all(files.map((f) => kv.set(`doc-${f.id}`, { type: f.type, data: f.data })));
  db.people.push(person);
  await save();
  alertAdmin('New team sign-up — approve?', `${name} · ${chosen.map((c) => c.name).join(', ') || 'no kirtan type'} · ${phone} · ${files.length} document(s) · set their role`, '/admin?tab=team', `member-${person.id}`);
  res.status(201).json({ pending: true });
});

app.post('/api/auth/login', async (req, res) => {
  throttle(`auth:${req.ip}`, 30);
  const role = req.body?.role === 'member' ? 'member' : 'user';
  const phone = readPhone(req.body?.phone);
  throttle(`auth:${role}:${phoneKey(phone)}`, 10);
  const account = (role === 'member' ? db.people : db.users).find((a) => a.passwordHash && samePhone(a.phone, phone));
  if (!(await checkPassword(req.body?.password, account?.passwordHash))) {
    fail(401, role === 'member' ? 'Incorrect mobile number or password. New to the team? Create an account first.' : 'Incorrect mobile number or password.');
  }
  if (account.pending) fail(403, 'Your account is waiting for the admin to approve it. You can log in once it is approved.');
  attempts.delete(`auth:${role}:${phoneKey(phone)}`);
  res.json({ token: auth.make(role, account.id, account.tokenVersion || 0), role, name: account.name });
});

/* ---------- customer account ---------- */

const myBookings = (user) => db.bookings.filter((b) => ownsBooking(user, b)).sort(byDate(todayKey()));

app.get('/api/me', requireUser, async (req, res) => {
  res.json({ user: userView(req.user), bookings: myBookings(req.user).map(customerView), unread: unreadIn(threadOf('u', req.user.id), 'other'), today: todayKey() });
});

app.put('/api/me', requireUser, async (req, res) => {
  const u = req.user;
  const b = req.body || {};
  const name = 'name' in b ? str(b.name, 80) : u.name;
  const email = 'email' in b ? str(b.email, 120) : u.email;
  if (name.length < 2) fail(400, 'Please enter your name.');
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) fail(400, 'Please enter a valid email or leave it empty.');
  Object.assign(u, { name, email, ...('location' in b && { location: readLocation(b.location) }) });
  await save();
  res.json({ user: userView(u) });
});

// Changing the password logs out every other device; this one gets a fresh token.
async function changePassword(account, body, role) {
  if (!(await checkPassword(body?.current, account.passwordHash))) fail(400, 'Your current password is not correct.');
  account.passwordHash = await hashPassword(readPassword(body?.password));
  account.tokenVersion = (account.tokenVersion || 0) + 1;
  await save();
  return auth.make(role, account.id, account.tokenVersion);
}
app.post('/api/me/password', requireUser, async (req, res) => {
  throttle(`pw:${req.ip}`, 10);
  res.json({ token: await changePassword(req.user, req.body, 'user') });
});

// The customer can add or correct the map location of an upcoming booking.
app.put('/api/me/bookings/:ref/location', requireUser, async (req, res) => {
  const booking = findOwnBooking(req, req.params.ref);
  if (!isActive(booking) || booking.date < todayKey()) fail(400, 'Only upcoming bookings can be changed.');
  const location = readLocation(req.body?.location);
  if (!location) fail(400, 'Please choose the place on the map.');
  booking.location = location;
  booking.updatedAt = new Date().toISOString();
  await save();
  tellAdmin('location', 'Venue location added 📍', `${booking.name} · ${slotText(booking)} · ${location.label}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

// The customer offers what they would like to pay; the admin accepts it or sets the bill amount.
app.post('/api/me/bookings/:ref/offer', requireUser, async (req, res) => {
  const booking = findOwnBooking(req, req.params.ref);
  if (!isActive(booking) || booking.date < todayKey()) fail(400, 'Offers can only be made on upcoming bookings.');
  if (booking.paymentStatus !== 'unpaid') fail(400, 'Payment for this booking has already been made.');
  const offer = readOffer(req.body?.amount, req.body?.note);
  if (!offer) fail(400, 'Please enter the amount you would like to offer.');
  booking.offer = offer;
  postMessage(threadOf('u', req.user.id), 'user', {
    kind: 'offer',
    text: `I would like to offer ${rupee(offer.amount)} for ${booking.ref} (${slotText(booking)}).${offer.note ? ` ${offer.note}` : ''}`,
    bookingId: booking.id,
    bookingIds: [booking.id],
    bookingRef: booking.ref,
    amount: offer.amount,
  });
  await save();
  tellAdmin('offer', `Offer: ${rupee(offer.amount)} 🙏`, `${booking.name} · ${slotText(booking)}${booking.amount ? ` · bill ${rupee(booking.amount)}` : ''}`, booking.ref);
  res.json({ booking: customerView(booking) });
});

app.get('/api/me/chat', requireUser, async (req, res) => {
  const thread = threadOf('u', req.user.id);
  if (markRead(thread, 'other')) await save();
  res.json({ messages: messagesOf(thread), phone: db.settings.phone });
});

app.post('/api/me/chat', requireUser, async (req, res) => {
  throttle(`chat:${req.ip}`, 120);
  const thread = threadOf('u', req.user.id);
  const m = postMessage(thread, 'user', { text: readChatText(req.body) });
  await save();
  chatAlert(thread, m);
  res.status(201).json({ messages: messagesOf(thread) });
});

/* ---------- team member dashboard ---------- */

// Kirtans a team member booked themselves (outside the site): the days and times they are busy.
const busyView = (p) =>
  (p.busy || [])
    .filter((k) => k.date >= addDaysKey(-60))
    .map(({ reminded: _r, ...k }) => k)
    .sort((a, b) => (a.date + a.start).localeCompare(b.date + b.start));
const busyTime = (k) => (k.start ? `${to12(k.start)} – ${to12(k.end)}` : 'whole day');
// Same day, and the times cross (a whole-day kirtan crosses everything that day).
const busyClashes = (k, b) => {
  if (k.date !== b.date) return false;
  if (!k.start) return true;
  const [s, e] = rangeOf(b);
  return k.start < e && s < k.end;
};
const docUrl = (doc) => doc && { ...doc, url: `/api/files/${doc.id}?${auth.fileQuery(doc.id)}` };
// A team member's profile, as they and the admin see it (never the password).
const memberView = (p) => ({
  id: p.id,
  name: p.name,
  phone: p.phone || '',
  address: p.address || '',
  role: p.role || '',
  skills: p.skills || [],
  active: p.active !== false,
  pending: !!p.pending,
  createdAt: p.createdAt || '',
  fatherName: p.fatherName || '',
  experience: p.experience || '',
  location: p.location || null,
  bank: p.bank || { holder: '', account: '', ifsc: '', bankName: '' },
  upiId: p.upiId || '',
  busy: busyView(p),
  docs: Object.fromEntries(Object.entries(p.docs || {}).map(([k, d]) => [k, docUrl(d)])),
  defaultPay: p.defaultPay ?? null,
  hasPassword: !!p.passwordHash,
  profileUpdatedAt: p.profileUpdatedAt || '',
});
const peopleView = () => db.people.map(memberView);

function teamPayload(p) {
  const duties = db.bookings.filter((b) => (b.assignees || []).some((a) => a.id === p.id)).sort(byDate(todayKey()));
  return {
    person: memberView(p),
    duties: duties.map((b) => dutyView(b, p)),
    // Their own team bookings, without the admin's commission (only the admin and the people who go see that).
    leaves: db.leaves
      .filter((l) => l.personId === p.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .map(({ commission: _c, commissionRate: _r, total: _t, ...l }) => l),
    // Teammates' bookings the admin put this person on: waiting for their yes / no, or accepted.
    bookedMe: db.leaves
      .filter((l) => askedLeave(l) && l.to >= todayKey() && (l.picks || []).some((x) => x.personId === p.id && replyOf(x) !== 'declined'))
      .map((l) => ({
        id: l.id,
        name: personOf(l.personId)?.name || l.personName,
        reason: l.reason,
        location: l.location || null,
        paymentMethod: l.paymentMethod || '',
        emergency: !!l.emergency,
        status: l.status,
        commissionRate: l.commissionRate ?? 0,
        sewas: l.picks
          .filter((x) => x.personId === p.id && replyOf(x) !== 'declined')
          .map((x) => {
            const b = x.bookingId && db.bookings.find((y) => y.id === x.bookingId);
            return {
              serviceName: b?.serviceName || x.serviceName || '',
              categoryName: x.categoryName || b?.categoryName || '',
              role: x.role || '',
              date: x.date || b?.date || l.from,
              start: x.start || '',
              end: x.end || '',
              pay: netPay(l, x), // what is theirs
              gross: x.pay, // what they collect when the member pays them in cash
              commission: pickCommission(l, x),
              commissionPaid: !!x.commissionPaidAt,
              reply: replyOf(x),
            };
          }),
      })),
    // Paid in cash, they hold the admin's commission: shown to them as a negative balance until the admin has it.
    commissionDue: cashCommissionDue().filter((d) => d.personId === p.id),
    teammates: db.people.filter((x) => x.id !== p.id && x.active).map((x) => ({ id: x.id, name: x.name, role: x.role || '' })),
    unread: unreadIn(threadOf('m', p.id), 'other'),
    roles: ROLES,
    docKinds: DOC_KINDS,
    today: todayKey(),
  };
}

app.get('/api/team/me', requireMember, async (req, res) => {
  res.json(teamPayload(req.person));
});

app.put('/api/team/profile', requireMember, async (req, res) => {
  const p = req.person;
  const b = req.body || {};
  const name = str(b.name, 80);
  if (name.length < 2) fail(400, 'Please enter your name.');
  const bank = {
    holder: str(b.bank?.holder, 80),
    account: digits(b.bank?.account).slice(0, 20),
    ifsc: str(b.bank?.ifsc, 11).toUpperCase(),
    bankName: str(b.bank?.bankName, 80),
  };
  if (bank.account && bank.account.length < 6) fail(400, 'The bank account number looks too short.');
  if (bank.ifsc && !/^[A-Z]{4}0[A-Z0-9]{6}$/.test(bank.ifsc)) fail(400, 'The IFSC code should look like SBIN0001234.');
  const upiId = str(b.upiId, 80).replace(/\s/g, '');
  if (upiId && !/^[\w.-]{2,}@[a-zA-Z][\w.-]*$/.test(upiId)) fail(400, 'The UPI ID should look like name@okaxis.');
  Object.assign(p, {
    name,
    fatherName: str(b.fatherName, 80),
    experience: str(b.experience, 300),
    address: str(b.address, 300),
    location: readLocation(b.location),
    bank,
    upiId,
    profileUpdatedAt: new Date().toISOString(),
  });
  await save();
  alertAdmin('Team profile updated', `${p.name} updated their profile.`, '/admin?tab=team', `profile-${p.id}`);
  res.json(teamPayload(p));
});

app.post(`${DOC_PATH}:kind`, express.json({ limit: '8mb' }), requireMember, async (req, res) => {
  const kind = req.params.kind;
  if (!DOC_KINDS[kind]) fail(404, 'Unknown document.');
  const file = readDoc(req.body?.dataUrl);
  const p = req.person;
  const id = uid();
  await kv.set(`doc-${id}`, file);
  const old = p.docs?.[kind];
  p.docs = { ...p.docs, [kind]: { id, type: file.type, name: str(req.body.name, 120), at: new Date().toISOString() } };
  p.profileUpdatedAt = new Date().toISOString();
  await save();
  if (old) await kv.set(`doc-${old.id}`, null);
  alertAdmin('Team document uploaded', `${p.name}: ${DOC_KINDS[kind]}`, '/admin?tab=team', `doc-${p.id}-${kind}`);
  res.json(teamPayload(p));
});

app.delete(`${DOC_PATH}:kind`, requireMember, async (req, res) => {
  const p = req.person;
  const old = p.docs?.[req.params.kind];
  if (old) {
    p.docs = Object.fromEntries(Object.entries(p.docs).filter(([k]) => k !== req.params.kind));
    await save();
    await kv.set(`doc-${old.id}`, null);
  }
  res.json(teamPayload(p));
});

// A kirtan the member booked themselves: the admin is told (with any sewa it clashes with) and the member gets reminders.
app.post('/api/team/busy', requireMember, async (req, res) => {
  const p = req.person;
  const b = req.body || {};
  const date = str(b.date, 10);
  const start = str(b.start, 5);
  const end = str(b.end, 5);
  const place = str(b.place, 120);
  if (!DATE_RE.test(date)) fail(400, 'Please choose the day.');
  if (date < todayKey()) fail(400, 'That day has already passed.');
  if (start || end) {
    if (!TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) fail(400, 'Enter both times (end after start), or leave both empty for the whole day.');
  }
  if (place.length < 2) fail(400, 'Please say where the kirtan is.');
  if ((p.busy || []).filter((k) => k.date >= todayKey()).length >= 200) fail(400, 'You have too many kirtans added. Remove some old ones first.');
  const k = { id: uid(), date, start, end: start ? end : '', place, note: str(b.note, 300), createdAt: new Date().toISOString(), reminded: {} };
  // The add itself tells them the time, so skip reminders that are already due.
  const t = k.start && reminderTimes({ date, slotTime: k.start });
  if (t && Date.now() >= t.day) k.reminded.day = true;
  if (t && Date.now() >= t.soon) k.reminded.soon = true;
  if (!k.start && date === todayKey() && Date.now() >= new Date(`${date}T06:00:00`).getTime()) k.reminded.day = true;
  p.busy = [...(p.busy || []), k];
  await save();
  const clash = db.bookings.filter((x) => isActive(x) && (x.assignees || []).some((a) => a.id === p.id) && busyClashes(k, x));
  alertAdmin(
    `📅 ${p.name} added a kirtan`,
    `${place} · ${shortDate(date)}, ${busyTime(k)}${clash.length ? ` · ⚠ clashes with ${clash.map((x) => `${x.serviceName} (${x.ref})`).join(', ')}` : ''}`,
    '/admin?tab=calendar',
    `busy-${k.id}`,
  );
  res.status(201).json(teamPayload(p));
});

app.delete('/api/team/busy/:id', requireMember, async (req, res) => {
  const p = req.person;
  const k = (p.busy || []).find((x) => x.id === req.params.id);
  if (!k) fail(404, 'Kirtan not found.');
  p.busy = p.busy.filter((x) => x.id !== k.id);
  await save();
  if (k.date >= todayKey()) alertAdmin(`📅 ${p.name} removed a kirtan`, `${k.place} · ${shortDate(k.date)}, ${busyTime(k)} — free again.`, '/admin?tab=calendar', `busy-${k.id}`);
  res.json(teamPayload(p));
});

// Team documents (Aadhaar, bank proof…) open only through a signed link given to that member or the admin.
app.get('/api/files/:id', async (req, res) => {
  const id = req.params.id;
  if (!/^[a-f0-9]{16}$/.test(id) || !auth.fileOk(id, req.query.exp, req.query.sig)) fail(403, 'This link has expired. Reload the page and open it again.');
  const file = await kv.get(`doc-${id}`);
  if (!file) fail(404, 'Not found.');
  res.set('Cache-Control', 'private, max-age=3600').type(file.type).send(Buffer.from(file.data, 'base64'));
});

function findDuty(req) {
  const booking = db.bookings.find((b) => b.id === req.params.id);
  const mine = booking?.assignees?.find((a) => a.id === req.person.id);
  if (!mine) fail(404, 'This sewa is not assigned to you.');
  return { booking, mine };
}

app.post('/api/team/duties/:id/confirm', requireMember, async (req, res) => {
  const { booking, mine } = findDuty(req);
  if (!isActive(booking) || booking.date < todayKey()) fail(400, 'This sewa is no longer upcoming.');
  Object.assign(mine, { state: 'confirmed', confirmedAt: new Date().toISOString() });
  tellIfConfirmed(booking);
  await save();
  tellAdmin('duty-ok', `${req.person.name} confirmed ✅${teamConfirmed(booking) ? (booking.status === 'confirmed' ? ' · the customer is told it is confirmed' : ' · the whole team is in — confirm the booking') : ''}`, slotText(booking), booking.ref);
  res.json(teamPayload(req.person));
});

// The member marks the sewa done (on the day or after). The admin is sent their QR to pay them (UPI), or told they
// hold the commission (cash). Once everyone on it is done, the booking is completed.
app.post('/api/team/duties/:id/done', requireMember, async (req, res) => {
  const { booking, mine } = findDuty(req);
  if (booking.status !== 'confirmed' && booking.status !== 'completed') fail(400, 'Only a confirmed sewa can be marked done.');
  if (booking.date > todayKey()) fail(400, 'You can mark it done on the day of the sewa.');
  if (mine.doneAt) fail(400, 'You already marked this sewa done.');
  mine.doneAt = new Date().toISOString();
  // Completed once everyone is done and the customer has paid; until then it waits for the payment.
  if (booking.status === 'confirmed' && booking.assignees.every((a) => a.doneAt) && booking.paymentStatus === 'paid') booking.status = 'completed';
  booking.updatedAt = mine.doneAt;
  await save();
  const amount = settleAmount(booking, mine);
  const mode = settleMode(booking);
  const next = mode === 'upi' ? `pay them ${rupee(amount)} by UPI — tap to scan their QR` : mode === 'cash' && amount > 0 ? `they collected cash and owe you ${rupee(amount)} commission` : slotText(booking);
  tellAdmin('duty-done', `${req.person.name} finished the sewa ✅`, `${booking.ref} · ${next}`, booking.ref);
  res.json(teamPayload(req.person));
});

// A team member may ask to be taken off a sewa, but not within 2 days of it.
app.post('/api/team/duties/:id/cancel-request', requireMember, async (req, res) => {
  const { booking, mine } = findDuty(req);
  if (!isActive(booking)) fail(400, `This sewa is already ${booking.status}.`);
  if (booking.date <= addDaysKey(2)) fail(400, 'A sewa can’t be cancelled within 2 days of the program. Please call the admin.');
  if (mine.cancelRequest?.status === 'pending') fail(400, 'Your cancellation request is already waiting for the admin.');
  const reason = str(req.body?.reason, 500);
  if (reason.length < 3) fail(400, 'Please give the reason.');
  mine.cancelRequest = { status: 'pending', reason, at: new Date().toISOString(), note: '' };
  await save();
  tellAdmin('duty-cancel', `${req.person.name} asks to be taken off`, `${slotText(booking)}. Reason: ${reason}`, booking.ref);
  res.json(teamPayload(req.person));
});

app.post('/api/team/duties/:id/cancel-request/withdraw', requireMember, async (req, res) => {
  const { mine } = findDuty(req);
  if (mine.cancelRequest?.status !== 'pending') fail(400, 'There is no pending request.');
  mine.cancelRequest = null;
  await save();
  res.json(teamPayload(req.person));
});

// Asking for a different bhet goes into the chat; the admin can set it from there.
app.post('/api/team/duties/:id/pay-request', requireMember, async (req, res) => {
  const { booking, mine } = findDuty(req);
  if (booking.status === 'cancelled') fail(400, 'This sewa was cancelled.');
  const amount = readAmount(req.body?.amount);
  const note = str(req.body?.note, 300);
  const thread = threadOf('m', req.person.id);
  for (const m of db.messages) if (m.thread === thread && m.kind === 'pay-request' && m.bookingId === booking.id && m.status === 'pending') m.status = 'replaced';
  const m = postMessage(thread, 'member', {
    kind: 'pay-request',
    text: `Please make my bhet ${rupee(amount)} for ${booking.ref} (${slotText(booking)})${mine.pay != null ? ` — now ${rupee(mine.pay)}` : ''}.${note ? ` ${note}` : ''}`,
    bookingId: booking.id,
    bookingRef: booking.ref,
    amount,
    status: 'pending',
  });
  await save();
  chatAlert(thread, m);
  res.json(teamPayload(req.person));
});

/* Team booking (stored as "leaves"): a team member asks for a Head Ragi, Side Ragi or Tabla to go in their place, with
 * the bhet they offer; the admin assigns the people. With sewas in those days, every sewa gets its own request;
 * otherwise they ask for one or more by day and time. Team bookings never block anyone: a member may have several on
 * the same dates and can still be assigned on them.
 * Less than a day's notice still goes through, marked as an emergency; within a day of the start it can't be withdrawn.
 * Status: pending (admin to assign) → assigned (waiting for each person's yes) → accepted (everyone said yes; the admin
 * confirms it to the member) → awaiting-payment (UPI: the member pays the bhet and sends the UTR) → approved (the
 * admin verified the payment; with cash, straight after the admin confirms). A person who declines sends it back to
 * pending for the admin to choose someone else. Their sewas are handed over only once it is approved. Once sent, the
 * member can only ask the admin to cancel it.
 * The admin keeps a commission (TEAM_COMMISSION_RATE % of each bhet) out of the bhet the member pays; the people who
 * go see and get the rest. */
const LEAVE_NOTICE_MS = 24 * 60 * 60 * 1000;
const LEAVE_MIN_PAY = 200; // least bhet they can offer a teammate
const TEAM_COMMISSION_RATE = 5;
// Commission on one request, and what the person who goes gets after it (bookings from before commission: all of it).
const pickCommission = (l, x) => Math.round((x.pay * (l.commissionRate ?? 0)) / 100);
const netPay = (l, x) => x.pay - pickCommission(l, x);
/* With cash, the member pays the whole bhet to the people who go, so each one owes the admin the commission on what
 * they accepted (until the admin marks it received). One row per person per team booking. */
function cashCommissionDue() {
  const due = [];
  for (const l of db.leaves) {
    if (l.paymentMethod !== 'cash' || !liveLeave(l)) continue;
    for (const id of new Set((l.picks || []).map((x) => x.personId).filter(Boolean))) {
      const owed = l.picks.filter((x) => x.personId === id && replyOf(x) === 'accepted' && !x.commissionPaidAt);
      const amount = owed.reduce((t, x) => t + pickCommission(l, x), 0);
      if (amount > 0) due.push({ leaveId: l.id, personId: id, name: personOf(id)?.name || '', inPlaceOf: personOf(l.personId)?.name || l.personName, from: l.from, to: l.to, amount });
    }
  }
  return due.sort((a, b) => a.from.localeCompare(b.from));
}
const replyOf = (x) => x.reply || (x.personId ? 'accepted' : ''); // bookings approved before replies existed count as accepted
const liveLeave = (l) => ['pending', 'assigned', 'accepted', 'awaiting-payment', 'approved'].includes(l.status);
// The people who go see it from the moment they're asked until it's over.
const askedLeave = (l) => ['assigned', 'accepted', 'awaiting-payment', 'approved'].includes(l.status);
// A pick whose sewa already moved to the person going (team bookings from before the admin's confirm step moved it on "yes").
const handedOver = (l, x) => !!x.handedOverAt || (replyOf(x) === 'accepted' && !!x.bookingId && !!db.bookings.find((b) => b.id === x.bookingId)?.assignees?.some((a) => a.id === x.personId));
/* Approved: every accepted sewa moves from the member to the person going. Returns what changed, so teamChanged()
 * can be called once the change is saved. */
function handOver(leave) {
  const at = new Date().toISOString();
  const changed = [];
  const skipped = [];
  for (const x of leave.picks || []) {
    if (replyOf(x) !== 'accepted' || !x.bookingId || handedOver(leave, x)) continue;
    const b = db.bookings.find((y) => y.id === x.bookingId);
    if (!b || !isActive(b) || !(b.assignees || []).some((a) => a.id === leave.personId)) continue; // already changed by hand
    try {
      changed.push({ booking: b, before: replaceAssignee(b, leave.personId, x.personId, netPay(leave, x)) });
      Object.assign(b.assignees.find((a) => a.id === x.personId), { state: 'confirmed', confirmedAt: at });
      x.handedOverAt = at;
      tellIfConfirmed(b);
    } catch (e) {
      skipped.push(`${b.ref}: ${e.message}`);
    }
  }
  return { changed, skipped };
}
// When a team booking really starts: its earliest booked time, or the start of the first day.
const leaveStartsAt = (from, picks) => {
  const times = picks.map((x) => new Date(`${x.date}T${x.start || '00:00'}:00`).getTime()).filter(Number.isFinite);
  return new Date(times.length ? Math.min(...times) : new Date(`${from}T00:00:00`).getTime());
};
const PAY_BY = { upi: 'UPI', cash: 'cash' }; // how the member pays the bhet to the people assigned
const pickWhen = (x) => `${shortDate(x.date)}${x.start ? ` ${x.start}–${x.end}` : ''}`;

app.post('/api/team/leaves', requireMember, async (req, res) => {
  const p = req.person;
  const from = str(req.body?.from, 10);
  const to = str(req.body?.to, 10) || from;
  if (!DATE_RE.test(from) || !DATE_RE.test(to)) fail(400, 'Choose the dates of your leave.');
  if (from < todayKey()) fail(400, 'Leave can’t start in the past.');
  if (to < from) fail(400, 'The last day must be on or after the first day.');
  if (to > addDaysKey(365)) fail(400, 'That is too far ahead.');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) fail(400, 'Please say why you need a teammate.');
  const sewas = db.bookings.filter((b) => isActive(b) && b.date >= from && b.date <= to && (b.assignees || []).some((a) => a.id === p.id));
  const given = Array.isArray(req.body?.picks) ? req.body.picks.slice(0, 40) : [];
  // Each request: which role they need and the bhet they offer (and the type of kirtan, below). The admin chooses the person.
  const readPick = (pick, what) => {
    const role = str(pick?.role, 20);
    if (!ROLES[role]) fail(400, `Choose Head Ragi, Side Ragi or Tabla for ${what}.`);
    const pay = Math.round(Number(pick.pay));
    if (!Number.isFinite(pay) || pay < LEAVE_MIN_PAY) fail(400, `Offer at least ₹${LEAVE_MIN_PAY} for ${what}.`);
    if (pay > 1000000) fail(400, 'That amount is too large.');
    return { role, pay };
  };
  let picks;
  if (sewas.length) {
    // Every sewa in these days gets its own request (different sewas, even on one day, can need different people).
    picks = sewas.map((b) => {
      const [start, end] = rangeOf(b);
      return { ...readPick(given.find((x) => x?.bookingId === b.id), `${b.serviceName} on ${shortDate(b.date)} (${b.slotTime})`), bookingId: b.id, serviceName: b.serviceName, categoryId: b.categoryId || '', categoryName: b.categoryName || '', date: b.date, start, end };
    });
  } else {
    // No sewas of their own: ask for one or more people, each on a day (and time) within these dates.
    if (!given.length) fail(400, 'Ask for at least one Head Ragi, Side Ragi or Tabla.');
    const kinds = publicCategories();
    picks = given.map((g, i) => {
      // The type of kirtan (e.g. with Raag / Kavishri), when the site has them — so the right people are chosen.
      const category = kinds.find((c) => c.id === str(g?.categoryId, 80));
      if (kinds.length && !category) fail(400, `Request ${i + 1}: choose the type of kirtan.`);
      const date = str(g?.date, 10) || from;
      if (!DATE_RE.test(date) || date < from || date > to) fail(400, `Request ${i + 1}: choose a day between the first and last day.`);
      const start = str(g?.start, 5);
      const end = str(g?.end, 5);
      if ((start || end) && !(TIME_RE.test(start) && TIME_RE.test(end) && end > start)) fail(400, `Request ${i + 1}: enter a start and end time (end after start), or leave both empty for the whole day.`);
      return { ...readPick(g, `request ${i + 1}`), categoryId: category?.id || '', categoryName: category?.name || '', date, start, end };
    });
  }
  const paymentMethod = str(req.body?.paymentMethod, 10);
  if (!PAY_BY[paymentMethod]) fail(400, 'Choose how you will pay the bhet — UPI or cash.');
  const location = readLocation(req.body?.location); // where the people taking their place should go
  const startsAt = leaveStartsAt(from, picks);
  const emergency = startsAt.getTime() - Date.now() < LEAVE_NOTICE_MS;
  const total = picks.reduce((s, x) => s + x.pay, 0);
  const commission = picks.reduce((s, x) => s + pickCommission({ commissionRate: TEAM_COMMISSION_RATE }, x), 0);
  db.meta.teamBillSeq = (db.meta.teamBillSeq || 0) + 1;
  const leave = {
    id: uid(),
    billNo: `TB-${new Date().getFullYear()}-${String(db.meta.teamBillSeq).padStart(4, '0')}`,
    personId: p.id,
    personName: p.name,
    from,
    to,
    reason,
    picks,
    total,
    commissionRate: TEAM_COMMISSION_RATE,
    commission,
    commissionPaid: false,
    paymentMethod,
    location,
    emergency,
    startsAt: startsAt.toISOString(),
    status: 'pending',
    note: '',
    createdAt: new Date().toISOString(),
  };
  db.leaves.push(leave);
  await save();
  const when = `${shortDate(from)}${to !== from ? ` – ${shortDate(to)}` : ''}`;
  const wanted = picks.map((x) => `${ROLES[x.role]}${x.categoryName ? ` (${x.categoryName})` : ''}`).join(', ');
  alertAdmin(
    `${emergency ? '🚨 Emergency: ' : ''}${p.name} needs ${wanted}`,
    `${when}${sewas.length ? ` · for ${sewas.length} of their sewa${sewas.length === 1 ? '' : 's'}` : ''} · ${rupee(total)} bhet (your commission ${rupee(commission)}) by ${PAY_BY[paymentMethod]} · assign the people${location ? ` · at ${location.label || 'a map pin'}` : ''}`,
    '/admin?tab=leave',
    `leave-${leave.id}`,
  );
  res.status(201).json(teamPayload(p));
});

app.delete('/api/team/leaves/:id', requireMember, async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id && l.personId === req.person.id);
  if (!leave) fail(404, 'Leave request not found.');
  if (leave.status !== 'pending') fail(400, 'Once the admin has assigned people it can’t be withdrawn — ask the admin to cancel it instead.');
  if (new Date(leave.startsAt || `${leave.from}T00:00:00`).getTime() - Date.now() < LEAVE_NOTICE_MS) fail(400, 'A team booking can’t be withdrawn within 1 day of its start — ask the admin to cancel it instead.');
  db.leaves = db.leaves.filter((l) => l !== leave);
  await save();
  res.json(teamPayload(req.person));
});

// Once the admin is on it (or within a day of the start), the member asks the admin to cancel instead.
app.post('/api/team/leaves/:id/cancel-request', requireMember, async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id && l.personId === req.person.id);
  if (!leave) fail(404, 'Team booking not found.');
  if (!liveLeave(leave) || leave.to < todayKey()) fail(400, 'This team booking can no longer be cancelled.');
  if (leave.cancelRequest?.status === 'pending') fail(400, 'Your cancellation request is already waiting for the admin.');
  const reason = str(req.body?.reason, 300);
  if (reason.length < 3) fail(400, 'Please give the reason.');
  leave.cancelRequest = { status: 'pending', reason, at: new Date().toISOString(), note: '' };
  await save();
  alertAdmin(`${req.person.name} asks to cancel a team booking`, `${shortDate(leave.from)}${leave.to !== leave.from ? ` – ${shortDate(leave.to)}` : ''} · ${reason}`, '/admin?tab=leave', `leave-${leave.id}`);
  res.json(teamPayload(req.person));
});

/* Paid by UPI (to the admin's UPI): they send the transaction ID and the admin verifies it. commissionPaid is the
 * admin's "received" mark; payment holds what they sent and whether the admin turned it down. */
app.post('/api/team/leaves/:id/payment', requireMember, async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id && l.personId === req.person.id);
  if (!leave) fail(404, 'Team booking not found.');
  if (leave.paymentMethod !== 'upi') fail(400, 'This team booking is paid in cash.');
  if (!liveLeave(leave)) fail(400, `This team booking is ${leave.status}.`);
  if (['pending', 'assigned', 'accepted'].includes(leave.status)) fail(400, 'You can pay once the admin confirms your team booking.');
  if (leave.commissionPaid) fail(400, 'The admin has already received this payment.');
  const utr = str(req.body?.utr, 40).replace(/\s/g, '');
  if (!/^[A-Za-z0-9]{6,40}$/.test(utr)) fail(400, 'Please enter the UPI transaction ID / UTR shown in your payment app.');
  leave.payment = { status: 'submitted', utr, at: new Date().toISOString(), note: '' };
  await save();
  alertAdmin(`💳 ${req.person.name} paid a team booking by UPI`, `${rupee(leave.total ?? 0)} · UTR ${utr} · please verify`, '/admin?tab=leave', `leave-${leave.id}`);
  res.json(teamPayload(req.person));
});

app.post('/api/team/leaves/:id/cancel-request/withdraw', requireMember, async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id && l.personId === req.person.id);
  if (leave?.cancelRequest?.status !== 'pending') fail(400, 'There is no pending request.');
  leave.cancelRequest = null;
  await save();
  res.json(teamPayload(req.person));
});

// The person the admin assigned says yes (the admin then confirms it to the member) or no (back to the admin).
app.post('/api/team/leaves/:id/answer', requireMember, async (req, res) => {
  const p = req.person;
  const leave = db.leaves.find((l) => l.id === req.params.id);
  const mine = (leave?.picks || []).filter((x) => x.personId === p.id && replyOf(x) === 'waiting');
  if (!leave || leave.status !== 'assigned' || !mine.length) fail(400, 'There is nothing waiting for your answer here. Reload the page.');
  const accept = req.body?.accept === true;
  const note = str(req.body?.note, 300);
  const at = new Date().toISOString();
  for (const x of mine) Object.assign(x, { reply: accept ? 'accepted' : 'declined', replyNote: note, repliedAt: at });
  const allIn = leave.picks.every((x) => replyOf(x) === 'accepted');
  if (!accept) leave.status = 'pending';
  else if (allIn) leave.status = 'accepted';
  await save();
  const owner = personOf(leave.personId);
  const what = mine.map((x) => `${ROLES[x.role] || 'Teammate'} ${pickWhen(x)}`).join('; ');
  if (accept) {
    alertAdmin(`${p.name} accepted ✅`, `In ${leave.personName}'s place · ${what}${allIn ? ' · everyone has accepted — confirm it to the member' : ''}`, '/admin?tab=leave', `leave-${leave.id}`);
    if (owner?.phone) notifyPhone(owner.phone, { title: `${p.name} will go in your place`, body: `${what}${allIn ? ' · waiting for the admin to confirm' : ''}`, url: '/team?tab=leave', tag: `leave-${leave.id}` }).catch(() => {});
  } else {
    alertAdmin(`${p.name} can't go — choose someone else`, `${leave.personName}'s team booking · ${what}${note ? ` · ${note}` : ''}`, '/admin?tab=leave', `leave-${leave.id}`);
  }
  res.json(teamPayload(p));
});

app.get('/api/team/chat', requireMember, async (req, res) => {
  const thread = threadOf('m', req.person.id);
  if (markRead(thread, 'other')) await save();
  res.json({ messages: messagesOf(thread), phone: db.settings.phone });
});

app.post('/api/team/chat', requireMember, async (req, res) => {
  throttle(`chat:${req.ip}`, 120);
  const thread = threadOf('m', req.person.id);
  const m = postMessage(thread, 'member', { text: readChatText(req.body) });
  await save();
  chatAlert(thread, m);
  res.status(201).json({ messages: messagesOf(thread) });
});

app.post('/api/team/password', requireMember, async (req, res) => {
  throttle(`pw:${req.ip}`, 10);
  res.json({ token: await changePassword(req.person, req.body, 'member') });
});

/* ---------- place search for the map location picker ---------- */

app.get('/api/geo/search', async (req, res) => {
  throttle(`geo:${req.ip}`, 300);
  const q = str(req.query.q, 120);
  if (q.length < 3) return res.json({ places: [] });
  try {
    res.json({ places: await searchPlaces(q) });
  } catch (e) {
    console.error('[sewa] Place search failed:', e.message);
    fail(502, 'Place search is not available right now. Use “My current location”, or try again shortly.');
  }
});

app.get('/api/geo/reverse', async (req, res) => {
  throttle(`geo:${req.ip}`, 300);
  const { lat, lng } = readLocation({ lat: req.query.lat, lng: req.query.lng });
  try {
    res.json({ label: await reversePlace(lat, lng) });
  } catch {
    res.json({ label: '' });
  }
});

/* ---------------- admin API ---------------- */

app.post('/api/admin/login', async (req, res) => {
  throttle(`login:${req.ip}`);
  const given = Buffer.from(String(req.body?.password || ''));
  const real = Buffer.from(ADMIN_PASSWORD);
  if (given.length !== real.length || !crypto.timingSafeEqual(given, real)) fail(401, 'Incorrect password.');
  attempts.delete(`login:${req.ip}`);
  res.json({ token: makeToken() });
});

app.use('/api/admin', requireAdmin);

app.post('/api/admin/push/subscribe', async (req, res) => {
  await addAdminSubscription(readSubscription(req.body?.subscription));
  res.json({ devices: adminDeviceCount() });
});

app.post('/api/admin/push/unsubscribe', async (req, res) => {
  await removeAdminSubscription(str(req.body?.endpoint, 1000));
  res.json({ devices: adminDeviceCount() });
});

app.post('/api/admin/push/test', async (_req, res) => {
  if (!adminDeviceCount()) fail(400, 'No admin device has notifications turned on yet.');
  await notifyAdmins({ title: 'Test notification ✅', body: 'Admin notifications are working on this device.', url: '/admin', tag: 'admin-test' });
  res.json({ devices: adminDeviceCount() });
});

app.get('/api/admin/data', async (_req, res) => {
  res.json({
    settings: db.settings,
    services: db.services,
    categories: db.categories || [],
    people: peopleView(),
    users: db.users.map((u) => ({ ...userView(u), bookings: db.bookings.filter((b) => ownsBooking(u, b)).length })),
    leaves: db.leaves,
    chats: threadsSummary(),
    roles: ROLES,
    docKinds: DOC_KINDS,
    slots: db.slots,
    blockedDates: db.blockedDates,
    blockedTimes: db.blockedTimes || [],
    gurpurabs: db.gurpurabs || [],
    jantriSync: db.meta.jantriSync || null,
    everyoneDevices: everyoneCount(),
    bookings: db.bookings,
    notifyPhones: Object.keys(db.pushSubs || {}),
    adminDevices: adminDeviceCount(),
    today: todayKey(),
  });
});

async function saveAboutImage(url) {
  const previous = db.settings.aboutImage;
  db.settings.aboutImage = url;
  try {
    await save();
  } catch (error) {
    if (db.settings.aboutImage === url) db.settings.aboutImage = previous;
    throw error;
  }
  const oldId = /^\/api\/about-image\/([a-f0-9]{16})$/.exec(previous)?.[1];
  if (oldId && !db.settings.aboutImage.endsWith(previous)) {
    await kv.set(`about-image-${oldId}`, null).catch((error) => console.error('Could not remove the old About photo:', error.message));
  }
}

app.put('/api/admin/settings', async (req, res) => {
  const b = req.body || {};
  const s = db.settings;
  // Validate before changing anything so a rejected save leaves settings untouched.
  const upiOn = 'upiEnabled' in b ? !!b.upiEnabled : s.upiEnabled;
  const upiId = 'upiId' in b ? str(b.upiId, 300) : s.upiId;
  if (upiOn && !upiId) fail(400, 'Enter your UPI ID, or turn UPI off.');
  if (upiId && !/^[\w.\-]{2,}@[a-zA-Z]{2,}$/.test(upiId)) fail(400, 'UPI ID looks wrong — it should look like name@okhdfcbank.');
  for (const key of ['siteName', 'gurmukhiTagline', 'tagline', 'about', 'phone', 'whatsapp', 'email', 'address', 'upiId', 'upiName', 'paymentNote']) {
    if (key in b) s[key] = str(b[key], key === 'about' || key === 'tagline' ? 1500 : 300);
  }
  for (const key of ['cashEnabled', 'upiEnabled', 'customTimeEnabled']) {
    if (key in b) s[key] = !!b[key];
  }
  for (const key of ['yearsOfSewa', 'programsDone', 'citiesCovered', 'maxAdvanceDays', 'offerMin', 'commissionAbove']) {
    if (key in b) s[key] = Math.max(0, Math.min(10000000, Math.round(Number(b[key]) || 0)));
  }
  if ('commissionRate' in b) s.commissionRate = Math.max(0, Math.min(100, Number(b.commissionRate) || 0));
  if (Array.isArray(b.gallery)) s.gallery = b.gallery.map((u) => str(u, 600)).filter(Boolean).slice(0, 40);
  if (Array.isArray(b.testimonials)) {
    s.testimonials = b.testimonials
      .map((t) => ({ name: str(t?.name, 80), place: str(t?.place, 80), text: str(t?.text, 500) }))
      .filter((t) => t.name && t.text)
      .slice(0, 30);
  }
  if ('aboutImage' in b) await saveAboutImage(str(b.aboutImage, 300));
  else await save();
  res.json({ settings: s });
});

app.post(ABOUT_IMAGE_PATH, express.json({ limit: '6mb' }), async (req, res) => {
  const image = readImage(req.body?.dataUrl, 4);
  const id = uid();
  await kv.set(`about-image-${id}`, image);
  await saveAboutImage(`/api/about-image/${id}`);
  res.status(201).json({ settings: db.settings });
});

app.delete(ABOUT_IMAGE_PATH, async (_req, res) => {
  await saveAboutImage('');
  res.json({ settings: db.settings });
});

const readService = (b, existing = {}) => {
  const name = str(b.name, 80);
  if (name.length < 2) fail(400, 'Service name is required.');
  const validSlots = new Set(db.slots.map((s) => s.id));
  return {
    ...existing,
    name,
    gurmukhi: str(b.gurmukhi, 80),
    description: str(b.description, 600),
    duration: str(b.duration, 40),
    icon: str(b.icon, 30) || 'music',
    color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#FF9933',
    allowedSlots: Array.isArray(b.allowedSlots) ? b.allowedSlots.filter((id) => validSlots.has(id)) : [],
    active: b.active !== false,
  };
};

app.post('/api/admin/services', async (req, res) => {
  const service = readService(req.body || {});
  let id = slugify(service.name);
  while (db.services.some((s) => s.id === id)) id = `${id}-${uid().slice(0, 4)}`;
  service.id = id;
  db.services.push(service);
  await save();
  res.status(201).json({ services: db.services });
});

app.put('/api/admin/services/:id', async (req, res) => {
  const idx = db.services.findIndex((s) => s.id === req.params.id);
  if (idx < 0) fail(404, 'Service not found.');
  db.services[idx] = readService(req.body || {}, db.services[idx]);
  await save();
  res.json({ services: db.services });
});

app.delete('/api/admin/services/:id', async (req, res) => {
  const id = req.params.id;
  db.services = db.services.filter((s) => s.id !== id);
  for (const c of db.categories || []) c.serviceIds = c.serviceIds.filter((x) => x !== id);
  for (const p of db.people || []) p.skills = (p.skills || []).filter((k) => k.serviceId !== id);
  await save();
  res.json({ services: db.services, categories: db.categories, people: peopleView() });
});

/* ---------- categories ---------- */

const readCategory = (b, existing = {}) => {
  const name = str(b.name, 80);
  if (name.length < 2) fail(400, 'Category name is required.');
  const valid = new Set(db.services.map((s) => s.id));
  const serviceIds = Array.isArray(b.serviceIds) ? [...new Set(b.serviceIds.filter((id) => valid.has(id)))] : [];
  if (!serviceIds.length) fail(400, 'Tick at least one sewa for this category.');
  return {
    ...existing,
    name,
    gurmukhi: str(b.gurmukhi, 80),
    description: str(b.description, 400),
    serviceIds,
    icon: str(b.icon, 30) || 'music',
    color: /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : '#E9B44C',
    active: b.active !== false,
  };
};

app.post('/api/admin/categories', async (req, res) => {
  const category = readCategory(req.body || {});
  let id = slugify(category.name);
  while ((db.categories || []).some((c) => c.id === id)) id = `${id}-${uid().slice(0, 4)}`;
  db.categories = [...(db.categories || []), { id, ...category }];
  await save();
  res.status(201).json({ categories: db.categories });
});

app.put('/api/admin/categories/:id', async (req, res) => {
  const idx = (db.categories || []).findIndex((c) => c.id === req.params.id);
  if (idx < 0) fail(404, 'Category not found.');
  db.categories[idx] = readCategory(req.body || {}, db.categories[idx]);
  // A person can't keep a skill for a sewa that is no longer in this category.
  for (const p of db.people || []) p.skills = (p.skills || []).filter((k) => k.categoryId !== req.params.id || db.categories[idx].serviceIds.includes(k.serviceId));
  await save();
  res.json({ categories: db.categories, people: peopleView() });
});

app.delete('/api/admin/categories/:id', async (req, res) => {
  db.categories = (db.categories || []).filter((c) => c.id !== req.params.id);
  for (const p of db.people || []) p.skills = (p.skills || []).filter((k) => k.categoryId !== req.params.id);
  await save();
  res.json({ categories: db.categories, people: peopleView() });
});

app.put('/api/admin/categories-order', async (req, res) => {
  const order = Array.isArray(req.body?.ids) ? req.body.ids : [];
  const pos = (id) => (order.indexOf(id) < 0 ? 1e9 : order.indexOf(id));
  db.categories = [...(db.categories || [])].sort((a, b) => pos(a.id) - pos(b.id));
  await save();
  res.json({ categories: db.categories });
});

/* ---------- team (people) ---------- */

const readPerson = (b, existing = {}) => {
  const name = str(b.name, 80);
  if (name.length < 2) fail(400, 'Name is required.');
  const serviceIds = new Set(db.services.map((s) => s.id));
  const catById = new Map((db.categories || []).map((c) => [c.id, c]));
  const seen = new Set();
  const skills = (Array.isArray(b.skills) ? b.skills : [])
    .map((k) => ({ categoryId: str(k?.categoryId, 80), serviceId: str(k?.serviceId, 80) }))
    .filter((k) => serviceIds.has(k.serviceId) && (!k.categoryId || catById.get(k.categoryId)?.serviceIds.includes(k.serviceId)))
    .filter((k) => !seen.has(k.categoryId + '|' + k.serviceId) && seen.add(k.categoryId + '|' + k.serviceId));
  const phone = str(b.phone, 20);
  if (phone && db.people.some((p) => p.id !== existing.id && samePhone(p.phone, phone))) fail(400, 'Another team member already has this mobile number.');
  const pay = b.defaultPay === '' || b.defaultPay == null ? null : Math.max(0, Math.min(10000000, Math.round(Number(b.defaultPay) || 0)));
  return { ...existing, name, phone, address: str(b.address, 300), role: ROLES[b.role] ? b.role : '', defaultPay: pay, skills, active: !existing.pending && b.active !== false };
};

// Approving a sign-up makes the person a normal (active) team member who can log in.
function approve(person, b) {
  if (!b.approve || !person.pending) return person;
  const { pending: _, ...rest } = person;
  return { ...rest, active: true, approvedAt: new Date().toISOString() };
}

// The admin sets (or resets) a team member's login password; it logs them out everywhere else.
async function applyPassword(person, password) {
  if (!password) return;
  if (!person.phone) fail(400, 'Add a mobile number first — team members log in with it.');
  person.passwordHash = await hashPassword(readPassword(password));
  person.tokenVersion = (person.tokenVersion || 0) + 1;
}

app.post('/api/admin/people', async (req, res) => {
  const person = { id: uid(), ...readPerson(req.body || {}) };
  await applyPassword(person, req.body?.password);
  db.people = [...(db.people || []), person];
  await save();
  res.status(201).json({ people: peopleView() });
});

app.put('/api/admin/people/:id', async (req, res) => {
  const idx = (db.people || []).findIndex((p) => p.id === req.params.id);
  if (idx < 0) fail(404, 'Person not found.');
  const wasPending = db.people[idx].pending;
  const person = approve(readPerson(req.body || {}, db.people[idx]), req.body || {});
  await applyPassword(person, req.body?.password);
  db.people[idx] = person;
  await save();
  if (wasPending && !person.pending) notifyPhone(person.phone, { title: 'Your team account is approved 🙏', body: 'You can now log in to see your sewas.', url: '/team', tag: `approved-${person.id}` }).catch(() => {});
  res.json({ people: peopleView() });
});

app.delete('/api/admin/people/:id', async (req, res) => {
  // Bookings keep the name they were assigned with, so history stays readable.
  const person = db.people.find((p) => p.id === req.params.id);
  db.people = (db.people || []).filter((p) => p.id !== req.params.id);
  db.gurbaniPlaylists = db.gurbaniPlaylists.filter((folder) => folder.owner !== `m:${req.params.id}`);
  await save();
  await Promise.all(Object.values(person?.docs || {}).map((d) => kv.set(`doc-${d.id}`, null)));
  res.json({ people: peopleView() });
});

// Assign team members to one booking (one time slot). Only people with a matching skill are allowed.
app.patch('/api/admin/bookings/:id/assign', async (req, res) => {
  const booking = db.bookings.find((b) => b.id === req.params.id);
  if (!booking) fail(404, 'Booking not found.');
  const ids = Array.isArray(req.body?.personIds) ? [...new Set(req.body.personIds)] : [];
  // People already on the booking keep their bhet and confirmation; new ones start with their usual bhet.
  const current = new Map((booking.assignees || []).map((a) => [a.id, a]));
  const assignees = ids.map((id) => {
    const person = (db.people || []).find((p) => p.id === id);
    if (!person) fail(400, 'That team member no longer exists.');
    if (current.has(id)) return { ...current.get(id), name: person.name };
    if (!canDo(person, booking)) fail(400, `${person.name} does not do ${booking.serviceName}${booking.categoryName ? ` in ${booking.categoryName}` : ''}.`);
    return { id: person.id, name: person.name, pay: person.defaultPay ?? null, state: 'assigned' };
  });
  const before = (booking.assignees || []).map((a) => a.id);
  booking.assignees = assignees;
  booking.updatedAt = new Date().toISOString();
  await save();
  teamChanged(booking, before);
  res.json({ booking });
});

app.put('/api/admin/services-order', async (req, res) => {
  const order = Array.isArray(req.body?.ids) ? req.body.ids : [];
  db.services.sort((a, b) => {
    const ia = order.indexOf(a.id);
    const ib = order.indexOf(b.id);
    return (ia < 0 ? 1e9 : ia) - (ib < 0 ? 1e9 : ib);
  });
  await save();
  res.json({ services: db.services });
});

app.put('/api/admin/slots', async (req, res) => {
  const list = Array.isArray(req.body?.slots) ? req.body.slots : fail(400, 'Invalid slots.');
  const seen = new Set();
  const slots = list.map((s) => {
    const label = str(s.label, 40);
    if (!label) fail(400, 'Every slot needs a name.');
    if (!TIME_RE.test(s.start) || !TIME_RE.test(s.end)) fail(400, `Check the times for “${label}”.`);
    if (s.end <= s.start) fail(400, `“${label}” must end after it starts.`);
    let id = str(s.id, 60) || slugify(label);
    while (seen.has(id)) id = `${id}-${uid().slice(0, 4)}`;
    seen.add(id);
    return { id, label, start: s.start, end: s.end };
  });
  slots.sort((a, b) => a.start.localeCompare(b.start));
  db.slots = slots;
  // Drop references to removed slots from services.
  for (const svc of db.services) svc.allowedSlots = (svc.allowedSlots || []).filter((id) => seen.has(id));
  await save();
  res.json({ slots: db.slots, services: db.services });
});

app.put('/api/admin/blocked-dates', async (req, res) => {
  const list = Array.isArray(req.body?.dates) ? req.body.dates : [];
  db.blockedDates = [...new Set(list.filter((d) => DATE_RE.test(d)))].sort();
  await save();
  res.json({ blockedDates: db.blockedDates });
});

// Block one or more times on a date: fixed slots ({ slotIds }) and/or a range ({ start, end }).
app.post('/api/admin/blocked-times', async (req, res) => {
  const b = req.body || {};
  const date = str(b.date, 10);
  if (!DATE_RE.test(date)) fail(400, 'Choose a date.');
  const note = str(b.note, 200);
  const ranges = (Array.isArray(b.slotIds) ? b.slotIds : []).map((id) => {
    const slot = db.slots.find((s) => s.id === id);
    if (!slot) fail(400, 'That time slot no longer exists.');
    return { start: slot.start, end: slot.end, label: slot.label };
  });
  if (b.start || b.end) {
    const start = str(b.start, 5);
    const end = str(b.end, 5);
    if (!TIME_RE.test(start) || !TIME_RE.test(end) || end <= start) fail(400, 'Enter a start and an end time (end after start).');
    ranges.push({ start, end, label: str(b.label, 60) });
  }
  if (!ranges.length) fail(400, 'Choose at least one time slot, or enter a time.');
  db.blockedTimes ||= [];
  for (const r of ranges) {
    if (db.blockedTimes.some((t) => t.date === date && t.start === r.start && t.end === r.end)) continue;
    db.blockedTimes.push({ id: uid(), date, ...r, note, createdAt: new Date().toISOString() });
  }
  db.blockedTimes.sort((x, y) => (x.date + x.start).localeCompare(y.date + y.start));
  await save();
  res.status(201).json({ blockedTimes: db.blockedTimes });
});

app.delete('/api/admin/blocked-times/:id', async (req, res) => {
  db.blockedTimes = (db.blockedTimes || []).filter((t) => t.id !== req.params.id);
  await save();
  res.json({ blockedTimes: db.blockedTimes });
});

app.patch('/api/admin/bookings/:id', async (req, res) => {
  const booking = db.bookings.find((b) => b.id === req.params.id);
  if (!booking) fail(404, 'Booking not found.');
  const status = req.body?.status;
  if (!['pending', 'confirmed', 'completed', 'cancelled'].includes(status)) fail(400, 'Invalid status.');
  const prevStatus = booking.status;
  const prevAmount = booking.amount;
  // Validate everything before changing the booking.
  const restoring = status !== 'cancelled' && booking.status === 'cancelled';
  const amount = status === 'confirmed' ? readAmount(req.body.amount) : null;
  const reason = str(req.body.reason, 500);
  if (status === 'cancelled' && reason.length < 3) fail(400, 'Please give a reason for cancelling.');
  if (status === 'completed' && booking.status !== 'completed' && booking.paymentStatus !== 'paid') fail(400, 'This booking can be marked completed once the customer’s payment (cash or UPI) is recorded.');
  if (restoring) Object.assign(booking, { cancelReason: '', cancelledBy: '', cancelledAt: '' });
  if (status === 'cancelled' || restoring) booking.cancelRequest = null;
  if (status === 'cancelled') {
    Object.assign(booking, { cancelReason: reason, cancelledBy: 'admin', cancelledAt: new Date().toISOString() });
  }
  if (status === 'confirmed') {
    billBooking(booking, amount);
    settleOffer(booking, amount);
  }
  booking.status = status;
  booking.updatedAt = new Date().toISOString();
  // The customer hears "confirmed" (with the bill) once the team has accepted too; a new amount only once they can see the bill.
  if (status === 'confirmed' && prevStatus !== 'confirmed') tellIfConfirmed(booking);
  else if (status === 'confirmed' && prevAmount !== booking.amount && booking.confirmedTeam) notifyBooking(booking, 'billUpdated');
  if (status !== 'confirmed' && status !== 'completed') booking.confirmedTeam = '';
  await save();
  if (status === 'cancelled' && prevStatus !== 'cancelled') {
    notifyBooking(booking, 'cancelled');
    notifyTeamCancelled(booking);
  }
  res.json({ booking });
});

app.patch('/api/admin/bookings/:id/cancel-request', async (req, res) => {
  const booking = db.bookings.find((b) => b.id === req.params.id);
  if (!booking) fail(404, 'Booking not found.');
  const request = booking.cancelRequest;
  if (request?.status !== 'pending') fail(400, 'There is no pending cancellation request.');
  if (req.body?.action === 'approve') {
    Object.assign(booking, {
      status: 'cancelled',
      cancelReason: request.reason,
      cancelledBy: 'customer',
      cancelledAt: new Date().toISOString(),
      cancelRequest: null,
    });
  } else if (req.body?.action === 'reject') {
    booking.cancelRequest = { ...request, status: 'rejected', note: str(req.body.note, 300) };
  } else {
    fail(400, 'Choose approve or reject.');
  }
  booking.updatedAt = new Date().toISOString();
  await save();
  notifyBooking(booking, req.body.action === 'approve' ? 'requestApproved' : 'requestRejected');
  if (req.body.action === 'approve') notifyTeamCancelled(booking);
  res.json({ booking });
});

app.patch('/api/admin/bookings/:id/payment', async (req, res) => {
  const booking = db.bookings.find((b) => b.id === req.params.id);
  if (!booking) fail(404, 'Booking not found.');
  const b = req.body || {};
  if (b.status === 'paid') {
    if (!['upi', 'cash'].includes(b.method)) fail(400, 'Choose UPI or Cash.');
    const amount = readAmount(b.amount);
    Object.assign(booking, {
      paymentMethod: b.method,
      paymentStatus: 'paid',
      amount,
      utr: b.method === 'upi' ? str(b.utr, 40) || booking.utr || '' : '',
      paymentNote: str(b.note, 300),
      paidAt: new Date().toISOString(),
    });
    // The team already marked it done and only the payment was missing.
    if (booking.status === 'confirmed' && booking.assignees?.length && booking.assignees.every((a) => a.doneAt)) booking.status = 'completed';
  } else if (b.status === 'unpaid') {
    Object.assign(booking, { paymentStatus: 'unpaid', utr: '', paidAt: '', paymentNote: '' });
  } else {
    fail(400, 'Invalid payment status.');
  }
  await save();
  if (b.status === 'paid') notifyBooking(booking, 'paid');
  res.json({ booking });
});


function billBooking(booking, amount) {
  booking.amount = amount;
  if (!booking.billNo) {
    db.meta.billSeq = (db.meta.billSeq || 0) + 1;
    booking.billNo = `${new Date().getFullYear()}-${String(db.meta.billSeq).padStart(4, '0')}`;
  }
  booking.billedAt = new Date().toISOString();
}

// Setting the bill answers a waiting offer: accepted when the amounts match, otherwise countered.
function settleOffer(booking, amount) {
  const offer = booking.offer;
  if (offer?.status !== 'pending') return;
  Object.assign(offer, { status: amount === offer.amount ? 'accepted' : 'countered', counter: amount, answeredAt: new Date().toISOString() });
  if (!booking.userId) return;
  const text =
    offer.status === 'accepted'
      ? `Your offer of ${rupee(offer.amount)} for ${booking.ref} is accepted 🙏`
      : `For ${booking.ref} the bill is ${rupee(amount)} (your offer was ${rupee(offer.amount)}).`;
  postMessage(threadOf('u', booking.userId), 'admin', { kind: 'system', text, bookingId: booking.id, bookingRef: booking.ref });
}

/* ---------- admin: offers, team bhet, duty cancellations, replacements ---------- */

const findBooking = (id) => db.bookings.find((b) => b.id === id) || fail(404, 'Booking not found.');
const findAssignee = (booking, personId) => (booking.assignees || []).find((a) => a.id === personId) || fail(404, 'That person is not on this booking.');

// Accept the customer's offer as the bill (confirming a pending booking), or decline it with a message.
app.patch('/api/admin/bookings/:id/offer', async (req, res) => {
  const booking = findBooking(req.params.id);
  const offer = booking.offer;
  if (!offer) fail(400, 'This booking has no offer.');
  if (!isActive(booking)) fail(400, `This booking is ${booking.status}.`);
  const prevStatus = booking.status;
  if (req.body?.action === 'accept') {
    if (booking.paymentStatus === 'paid') fail(400, 'This booking is already paid.');
    offer.status = 'pending'; // so settleOffer records it as accepted
    billBooking(booking, offer.amount);
    settleOffer(booking, offer.amount);
    booking.status = 'confirmed';
    // Accepting the offer is the admin's yes only — the customer is told once the team has accepted too.
    if (prevStatus !== 'confirmed') tellIfConfirmed(booking);
    else if (booking.confirmedTeam) notifyBooking(booking, 'billUpdated');
  } else if (req.body?.action === 'decline') {
    const note = str(req.body.note, 300);
    Object.assign(offer, { status: 'declined', note: note || offer.note, reply: note, answeredAt: new Date().toISOString() });
    if (booking.userId) {
      const m = postMessage(threadOf('u', booking.userId), 'admin', {
        kind: 'system',
        text: `About your offer of ${rupee(offer.amount)} for ${booking.ref}: ${note || 'we are not able to accept this amount. Please message us to talk about it.'}`,
        bookingId: booking.id,
        bookingRef: booking.ref,
      });
      chatAlert(m.thread, m);
    }
  } else {
    fail(400, 'Choose accept or decline.');
  }
  booking.updatedAt = new Date().toISOString();
  await save();
  res.json({ booking });
});

// Bhet (payment) for one team member on one booking. Answers their pending request for it, if any.
app.patch('/api/admin/bookings/:id/assignees/:personId', async (req, res) => {
  const booking = findBooking(req.params.id);
  const a = findAssignee(booking, req.params.personId);
  const raw = req.body?.pay;
  const pay = raw === '' || raw == null ? null : Math.max(0, Math.min(10000000, Math.round(Number(raw))));
  if (pay !== null && !Number.isFinite(pay)) fail(400, 'Enter the amount in rupees.');
  const changed = a.pay !== pay;
  a.pay = pay;
  const thread = threadOf('m', a.id);
  for (const m of db.messages) if (m.thread === thread && m.kind === 'pay-request' && m.bookingId === booking.id && m.status === 'pending') Object.assign(m, { status: 'answered', answer: pay });
  if (changed && pay !== null) postMessage(thread, 'admin', { kind: 'system', text: `Your bhet for ${booking.ref} (${slotText(booking)}) is now ${rupee(pay)}.`, bookingId: booking.id, bookingRef: booking.ref });
  booking.updatedAt = new Date().toISOString();
  await save();
  if (changed && pay !== null) notifyPerson(personOf(a.id), 'pay', booking, { pay });
  res.json({ booking });
});

// UPI: the admin paid this member their bhet. Cash: the admin received the commission from them. Or undo either.
app.patch('/api/admin/bookings/:id/assignees/:personId/settle', async (req, res) => {
  const booking = findBooking(req.params.id);
  const a = findAssignee(booking, req.params.personId);
  const mode = settleMode(booking);
  if (!mode) fail(400, 'The customer has not chosen UPI or cash for this booking.');
  if (req.body?.settled === false) {
    Object.assign(a, { settledAt: '', settledAmount: null });
  } else {
    if (booking.status === 'cancelled') fail(400, 'This booking is cancelled.');
    if (a.pay == null) fail(400, `Set ${a.name}’s bhet first.`);
    if (a.settledAt) fail(400, 'Already marked.');
    Object.assign(a, { settledAmount: settleAmount(booking, a), settledAt: new Date().toISOString() });
  }
  booking.updatedAt = new Date().toISOString();
  await save();
  if (a.settledAt) notifyPerson(personOf(a.id), mode === 'upi' ? 'paidOut' : 'commissionIn', booking, { amount: a.settledAmount });
  res.json({ booking });
});

// The admin marks a team member as confirmed for them (e.g. they said yes on the phone), or takes it back.
app.patch('/api/admin/bookings/:id/assignees/:personId/confirm', async (req, res) => {
  const booking = findBooking(req.params.id);
  const a = findAssignee(booking, req.params.personId);
  if (!isActive(booking)) fail(400, `This booking is ${booking.status}.`);
  if (req.body?.confirmed === false) Object.assign(a, { state: 'assigned', confirmedAt: '', confirmedBy: '' });
  else if (a.state !== 'confirmed') Object.assign(a, { state: 'confirmed', confirmedAt: new Date().toISOString(), confirmedBy: 'admin' });
  tellIfConfirmed(booking);
  booking.updatedAt = new Date().toISOString();
  await save();
  res.json({ booking });
});

// A team member asked to be taken off this booking: approve (removes them) or reject.
app.patch('/api/admin/bookings/:id/assignees/:personId/cancel', async (req, res) => {
  const booking = findBooking(req.params.id);
  const a = findAssignee(booking, req.params.personId);
  if (a.cancelRequest?.status !== 'pending') fail(400, 'There is no pending request.');
  const person = personOf(a.id);
  const note = str(req.body?.note, 300);
  if (req.body?.action === 'approve') {
    booking.assignees = booking.assignees.filter((x) => x.id !== a.id);
    notifyPerson(person, 'cancelApproved', booking);
  } else if (req.body?.action === 'reject') {
    a.cancelRequest = { ...a.cancelRequest, status: 'rejected', note };
    notifyPerson(person, 'cancelRejected', booking, { note });
  } else {
    fail(400, 'Choose approve or reject.');
  }
  booking.updatedAt = new Date().toISOString();
  await save();
  res.json({ booking });
});

// Put another team member in someone's place on a booking (e.g. while they are on leave). The bhet stays the same.
function replaceAssignee(booking, fromId, toId, pay) {
  const idx = (booking.assignees || []).findIndex((a) => a.id === fromId);
  if (idx < 0) fail(400, 'That person is not on this booking.');
  const to = db.people.find((p) => p.id === toId);
  if (!to) fail(400, 'Choose who should take their place.');
  if (!to.active) fail(400, `${to.name} is inactive.`);
  if (booking.assignees.some((a) => a.id === toId)) fail(400, `${to.name} is already on this booking.`);
  if (!canDo(to, booking)) fail(400, `${to.name} does not do ${booking.serviceName}${booking.categoryName ? ` in ${booking.categoryName}` : ''}.`);
  const before = booking.assignees.map((a) => a.id);
  const from = booking.assignees[idx];
  booking.assignees[idx] = { id: to.id, name: to.name, pay: pay ?? from.pay ?? to.defaultPay ?? null, state: 'assigned', replaces: from.name };
  booking.updatedAt = new Date().toISOString();
  return before;
}

app.post('/api/admin/bookings/:id/replace', async (req, res) => {
  const booking = findBooking(req.params.id);
  const before = replaceAssignee(booking, str(req.body?.fromId, 40), str(req.body?.toId, 40));
  await save();
  teamChanged(booking, before);
  res.json({ booking });
});

/* ---------- admin: team bookings (stored as leave) ---------- */

const leaveWhen = (l) => `${shortDate(l.from)}${l.to !== l.from ? ` – ${shortDate(l.to)}` : ''}`;
// Tell everyone the admin asked (still waiting, or accepted without a sewa — a sewa already handed over stays theirs).
function tellAssigned(leave, title) {
  for (const id of new Set((leave.picks || []).filter((x) => x.personId && (replyOf(x) === 'waiting' || (replyOf(x) === 'accepted' && !handedOver(leave, x)))).map((x) => x.personId))) {
    const who = personOf(id);
    const mine = leave.picks.filter((x) => x.personId === id);
    if (who?.phone) notifyPhone(who.phone, { title, body: mine.map((x) => `${pickWhen(x)} · ₹${netPay(leave, x)}`).join('; '), url: '/team', tag: `leave-${leave.id}-${id}` }).catch(() => {});
  }
}

/* Assign a person to every request and ask them (approve), confirm it to the member once everyone accepted (confirm),
 * reject, cancel, answer a cancellation request (keep), or mark the payment received (paid / unpaid). */
app.patch('/api/admin/leaves/:id', async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id);
  if (!leave) fail(404, 'Team booking not found.');
  const action = req.body?.action;
  if (!['approve', 'confirm', 'reject', 'cancel', 'keep', 'paid', 'unpaid', 'settle', 'unsettle'].includes(action)) fail(400, 'Choose approve or reject.');
  const note = str(req.body?.note, 300);
  const now = new Date().toISOString();
  const owner = personOf(leave.personId);
  const tellOwner = (title, body = leaveWhen(leave)) => owner?.phone && notifyPhone(owner.phone, { title, body: `${body}${note ? ` · ${note}` : ''}`, url: '/team?tab=leave', tag: `leave-${leave.id}` }).catch(() => {});
  let handed = { changed: [], skipped: [] };
  // Booked: the sewas move to the people going, and they and the member hear it's on.
  const approve = () => {
    leave.status = 'approved';
    handed = handOver(leave);
    tellOwner('Team booking confirmed 🙏', `${leaveWhen(leave)} · it's booked`);
    for (const id of new Set(leave.picks.map((x) => x.personId).filter(Boolean))) {
      const who = personOf(id);
      if (who?.phone) notifyPhone(who.phone, { title: `Booked: you go in ${leave.personName}'s place ✅`, body: leave.picks.filter((x) => x.personId === id).map(pickWhen).join('; '), url: '/team?tab=leave', tag: `leave-${leave.id}-${id}` }).catch(() => {});
    }
  };

  if (action === 'confirm') {
    if (leave.status !== 'accepted') fail(400, leave.status === 'assigned' ? 'Wait until everyone you asked has accepted.' : `This team booking is ${leave.status}.`);
    // UPI: the member pays first (unless they already have); cash: booked straight away, as before.
    if (leave.paymentMethod === 'upi' && !leave.commissionPaid) {
      leave.status = 'awaiting-payment';
      tellOwner('Confirmed — please pay to book it 🙏', `${leaveWhen(leave)} · pay the bhet by UPI on your Team booking page and send the transaction ID`);
    } else approve();
  } else if (action === 'paid' || action === 'unpaid') {
    Object.assign(leave, { commissionPaid: action === 'paid', commissionPaidAt: action === 'paid' ? now : '' });
    if (action === 'paid' && leave.status === 'awaiting-payment') approve();
    // Answering a UPI payment they sent: verified, or not found (they're told and can send it again).
    if (leave.payment?.status === 'submitted' || leave.payment?.status === 'verified') {
      leave.payment = { ...leave.payment, status: action === 'paid' ? 'verified' : 'rejected', note };
      tellOwner(action === 'paid' ? 'Payment received ✓' : 'UPI payment not received', action === 'paid' ? `${leaveWhen(leave)} · thank you 🙏` : `${leaveWhen(leave)} · UTR ${leave.payment.utr} — please check and send it again`);
    }
  } else if (action === 'settle' || action === 'unsettle') {
    // Cash: one person handed over the commission they collected on this booking (or that is undone).
    const personId = str(req.body?.personId, 40);
    const theirs = (leave.picks || []).filter((x) => x.personId === personId && replyOf(x) === 'accepted');
    if (!theirs.length) fail(400, 'That person has nothing accepted on this team booking.');
    for (const x of theirs) x.commissionPaidAt = action === 'settle' ? now : '';
    // The member's bill counts as settled once everyone's commission is in.
    const accepted = leave.picks.filter((x) => replyOf(x) === 'accepted');
    Object.assign(leave, { commissionPaid: accepted.length > 0 && accepted.every((x) => x.commissionPaidAt), commissionPaidAt: action === 'settle' ? now : '' });
    const who = personOf(personId);
    if (action === 'settle' && who?.phone) notifyPhone(who.phone, { title: 'Commission received ✓', body: `${rupee(theirs.reduce((t, x) => t + pickCommission(leave, x), 0))} for ${leave.personName}'s team booking — thank you 🙏`, url: '/team?tab=leave', tag: `leave-${leave.id}-${personId}` }).catch(() => {});
  } else if (action === 'keep') {
    if (leave.cancelRequest?.status !== 'pending') fail(400, 'There is no pending cancellation request.');
    leave.cancelRequest = { ...leave.cancelRequest, status: 'rejected', note };
    tellOwner('Team booking stays as it is');
  } else if (action === 'approve') {
    if (leave.status !== 'pending' && leave.status !== 'assigned') fail(400, `This team booking is already ${leave.status}.`);
    // A person for every request (by its position) not yet accepted; each is asked and gets the bhet that was offered.
    const assign = req.body?.assign && typeof req.body.assign === 'object' ? req.body.assign : {};
    const asked = [];
    const chosen = (leave.picks || []).map((x, i) => {
      if (replyOf(x) === 'accepted') return { ...x, name: personOf(x.personId)?.name || '' };
      const id = str(assign[i] ?? (replyOf(x) === 'declined' ? '' : x.personId) ?? '', 40);
      const what = `${ROLES[x.role] || 'the teammate'} on ${pickWhen(x)}`;
      if (!id) fail(400, `Choose who goes as ${what}.`);
      const who = db.people.find((q) => q.id === id && q.active && !q.pending && q.id !== leave.personId);
      if (!who) fail(400, `Choose an active team member as ${what}.`);
      if (id === x.personId && replyOf(x) === 'waiting') return { ...x, name: who.name };
      asked.push(i);
      return { ...x, personId: id, name: who.name, reply: 'waiting', replyNote: '', repliedAt: '' };
    });
    // One person can't be in two places at once (no time = the whole day).
    const span = (x) => [x.start || '00:00', x.end || '24:00'];
    for (const [i, x] of chosen.entries()) {
      const clash = chosen.slice(i + 1).find((y) => y.personId === x.personId && y.date === x.date && overlaps(...span(x), ...span(y)));
      if (clash) fail(400, `${x.name} would be in two places at once on ${shortDate(x.date)}. Choose someone else for one of them.`);
    }
    leave.picks = chosen.map(({ name: _, ...x }) => x);
    leave.status = leave.picks.every((x) => replyOf(x) === 'accepted') ? 'accepted' : 'assigned';
    for (const id of new Set(asked.map((i) => leave.picks[i].personId))) {
      const who = personOf(id);
      const mine = asked.map((i) => leave.picks[i]).filter((x) => x.personId === id);
      if (who?.phone) {
        notifyPhone(who.phone, {
          title: `${leave.emergency ? '🚨 ' : ''}Can you go in ${leave.personName}'s place? 🙏`,
          body: `${mine.map((x) => `${ROLES[x.role] || 'Teammate'}${x.categoryName ? ` (${x.categoryName})` : ''} ${pickWhen(x)} · ₹${netPay(leave, x)}`).join('; ')} · accept or decline on your Team booking page`,
          url: '/team?tab=leave',
          tag: `leave-${leave.id}-${id}`,
        }).catch(() => {});
      }
    }
    if (asked.length) tellOwner('People assigned 🙏', `${leaveWhen(leave)} · waiting for them to accept`);
  } else {
    if (action === 'reject' && leave.status !== 'pending' && leave.status !== 'assigned') fail(400, 'Only a waiting team booking can be rejected — cancel it instead.');
    if (action === 'cancel' && !liveLeave(leave)) fail(400, `This team booking is already ${leave.status}.`);
    tellAssigned(leave, `${leave.personName}'s team booking was ${action === 'reject' ? 'not approved' : 'cancelled'} — you're not needed`);
    leave.status = action === 'reject' ? 'rejected' : 'cancelled';
    if (leave.cancelRequest?.status === 'pending') leave.cancelRequest = { ...leave.cancelRequest, status: 'approved', note };
    leave.note = note;
    tellOwner(action === 'reject' ? 'Team booking not approved' : 'Team booking cancelled');
  }
  if (!['paid', 'unpaid', 'settle', 'unsettle', 'keep'].includes(action)) leave.decidedAt = now;
  await save();
  for (const { booking, before } of handed.changed) teamChanged(booking, before);
  res.json({ leaves: db.leaves, bookings: handed.changed.length ? db.bookings : undefined, skipped: handed.skipped });
});

// Remove a team booking for good. A live one is cancelled first, so the people asked hear about it.
app.delete('/api/admin/leaves/:id', async (req, res) => {
  const leave = db.leaves.find((l) => l.id === req.params.id);
  if (!leave) fail(404, 'Team booking not found.');
  if (liveLeave(leave) && leave.to >= todayKey()) tellAssigned(leave, `${leave.personName}'s team booking was cancelled — you're not needed`);
  db.leaves = db.leaves.filter((l) => l !== leave);
  await save();
  res.json({ leaves: db.leaves });
});

/* ---------- admin: chat ---------- */

function threadsSummary() {
  return db.threads
    .filter((t) => t.lastAt)
    .map((t) => {
      const [kind, id] = t.id.split(':');
      const who = kind === 'u' ? db.users.find((u) => u.id === id) : personOf(id);
      const last = db.messages.findLast((m) => m.thread === t.id);
      return {
        id: t.id,
        kind: kind === 'u' ? 'user' : 'member',
        name: who?.name || 'Removed account',
        phone: who?.phone || '',
        role: kind === 'm' ? ROLES[who?.role] || '' : '',
        lastAt: t.lastAt,
        last: last ? { text: last.text, from: last.from, kind: last.kind } : null,
        unread: unreadIn(t.id, 'admin'),
      };
    })
    .sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

function chatTarget(thread) {
  const [kind, id] = String(thread).split(':');
  const who = kind === 'u' ? db.users.find((u) => u.id === id) : kind === 'm' ? personOf(id) : null;
  if (!who) fail(404, 'That account no longer exists.');
  return { kind: kind === 'u' ? 'user' : 'member', who };
}

app.get('/api/admin/chats', async (_req, res) => {
  res.json({ chats: threadsSummary() });
});

app.get('/api/admin/chats/:thread', async (req, res) => {
  const thread = req.params.thread;
  const { kind, who } = chatTarget(thread);
  if (markRead(thread, 'admin')) await save();
  res.json({ messages: messagesOf(thread), with: { kind, name: who.name, phone: who.phone || '', role: ROLES[who.role] || '' } });
});

app.post('/api/admin/chats/:thread', async (req, res) => {
  const thread = req.params.thread;
  chatTarget(thread);
  const m = postMessage(thread, 'admin', { text: readChatText(req.body) });
  await save();
  chatAlert(thread, m);
  res.status(201).json({ messages: messagesOf(thread), chats: threadsSummary() });
});

/* ---------- admin: customer accounts ---------- */

app.post('/api/admin/users/:id/password', async (req, res) => {
  const user = db.users.find((u) => u.id === req.params.id);
  if (!user) fail(404, 'Account not found.');
  user.passwordHash = await hashPassword(readPassword(req.body?.password));
  user.tokenVersion = (user.tokenVersion || 0) + 1;
  await save();
  res.json({ ok: true });
});

app.delete('/api/admin/users/:id', async (req, res) => {
  // Bookings stay (they keep the name and number); only the login and its chat are removed.
  const thread = threadOf('u', req.params.id);
  db.users = db.users.filter((u) => u.id !== req.params.id);
  db.gurbaniPlaylists = db.gurbaniPlaylists.filter((folder) => folder.owner !== `u:${req.params.id}`);
  db.messages = db.messages.filter((m) => m.thread !== thread);
  db.threads = db.threads.filter((t) => t.id !== thread);
  await save();
  res.json({ ok: true });
});

/* ---------- admin: Gurpurab ---------- */

const sortGurpurabs = () => db.gurpurabs.sort((a, b) => a.date.localeCompare(b.date));
const readGurpurab = (b, existing = {}) => {
  if (!GURPURAB_KINDS[b.kind]) fail(400, 'Choose the type of day (Prakash Purab, Gurgaddi Diwas, Jyoti Jot Divas, Shaheedi Purab, Sangrand, Pooranmashi or Dasvin).');
  const name = str(b.name, 120);
  if (name.length < 2) fail(400, GURPURAB_KINDS[b.kind].monthly ? 'Enter the month, e.g. Maghar.' : 'Enter the name, e.g. Sri Guru Nanak Dev Ji.');
  const date = str(b.date, 10);
  if (!DATE_RE.test(date)) fail(400, 'Choose the date.');
  const images = (Array.isArray(b.images) ? b.images : []).filter((id) => /^[a-f0-9]{16}$/.test(id)).slice(0, 8);
  return { ...existing, kind: b.kind, name, gurmukhi: str(b.gurmukhi, 120), date, images, active: b.active !== false, noticeSentFor: existing.noticeSentFor || '' };
};
const dropImages = (ids) => Promise.all(ids.map((id) => kv.set(`gp-img-${id}`, null)));

app.post('/api/admin/gurpurabs/sync', async (_req, res) => {
  await updateJantri(true);
  res.json({ gurpurabs: db.gurpurabs, jantriSync: db.meta.jantriSync });
});

app.post('/api/admin/gurpurabs', async (req, res) => {
  db.gurpurabs = [...(db.gurpurabs || []), { id: uid(), ...readGurpurab(req.body || {}) }];
  sortGurpurabs();
  await save();
  res.status(201).json({ gurpurabs: db.gurpurabs });
});

app.put('/api/admin/gurpurabs/:id', async (req, res) => {
  const g = (db.gurpurabs || []).find((x) => x.id === req.params.id);
  if (!g) fail(404, 'Not found.');
  const body = req.body || {};
  const next = readGurpurab(body);
  await dropImages((g.images || []).filter((id) => !next.images.includes(id)));
  if (!db.gurpurabs.includes(g)) fail(404, 'Not found.');
  const edited = { ...g, ...next, noticeSentFor: g.noticeSentFor };
  editJantriDay(edited, g, body, db, todayKey());
  Object.assign(g, edited);
  sortGurpurabs();
  await save();
  res.json({ gurpurabs: db.gurpurabs });
});

app.delete('/api/admin/gurpurabs/:id', async (req, res) => {
  const g = (db.gurpurabs || []).find((x) => x.id === req.params.id);
  if (g) await dropImages(g.images || []);
  db.gurpurabs = (db.gurpurabs || []).filter((x) => x.id !== req.params.id);
  await save();
  res.json({ gurpurabs: db.gurpurabs });
});

// Send the "upcoming Gurpurab" notification to everyone right now.
app.post('/api/admin/gurpurabs/:id/notify', async (req, res) => {
  const g = (db.gurpurabs || []).find((x) => x.id === req.params.id);
  if (!g) fail(404, 'Not found.');
  if (g.date < todayKey()) fail(400, 'This day has passed — change its date to next year first.');
  if (!everyoneCount()) fail(400, 'Nobody has turned on notifications yet.');
  const sent = await sendGurpurabNotice(g);
  res.json({ gurpurabs: db.gurpurabs, sent });
});

app.post(GP_IMAGE_PATH, express.json({ limit: '6mb' }), async (req, res) => {
  const image = readImage(req.body?.dataUrl, 4);
  const id = uid();
  await kv.set(`gp-img-${id}`, image);
  res.status(201).json({ id, url: gpImageUrl(id) });
});

app.post(QR_PATH, express.json({ limit: '4mb' }), async (req, res) => {
  const match = /^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/.exec(req.body?.dataUrl || '');
  if (!match) fail(400, 'Please upload a PNG, JPG or WebP image.');
  const data = Buffer.from(match[2], 'base64');
  if (data.length > 3 * 1024 * 1024) fail(400, 'Image is too large (max 3 MB).');
  qrCache = { type: match[1], data: match[2] };
  await kv.set('upi-qr', qrCache);
  db.settings.upiQr = `/api/upi-qr?v=${Date.now()}`;
  await save();
  res.json({ settings: db.settings });
});

app.delete(QR_PATH, async (_req, res) => {
  qrCache = null;
  await kv.set('upi-qr', null);
  db.settings.upiQr = '';
  await save();
  res.json({ settings: db.settings });
});

// Bulk delete (e.g. clearing out test bookings). Removes the records permanently.
app.post('/api/admin/bookings/delete', async (req, res) => {
  const ids = new Set(Array.isArray(req.body?.ids) ? req.body.ids.filter((x) => typeof x === 'string') : []);
  if (!ids.size) fail(400, 'Select at least one booking.');
  const before = db.bookings.length;
  db.bookings = db.bookings.filter((b) => !ids.has(b.id));
  await save();
  res.json({ deleted: before - db.bookings.length });
});

app.delete('/api/admin/bookings/:id', async (req, res) => {
  db.bookings = db.bookings.filter((b) => b.id !== req.params.id);
  await save();
  res.json({ ok: true });
});

/* ---------- posts: photos and videos of kirtans, shown on the site ----------
 * Team members (and the admin, as the jatha or for a member) post 1–10 photos / videos with a caption and optional
 * music. Visitors like (once per account or device) and share them; each member has a public profile with their posts.
 * Files are uploaded first (POST …/media gives a one-time upload link), then the post names them. */
const MAX_POST_MEDIA = 10;
const uploads = new Map(); // upload id -> { owner, key, kind, type, at, done } — kept for a few hours
const UPLOAD_TTL = 6 * 60 * 60 * 1000;
// Files uploaded before R2 was set up stay in the built-in storage; their links say so (?l=1).
const mediaUrl = (id, local) => `/api/media/${id}${local ? '?l=1' : ''}`;

function startUpload(owner, body) {
  for (const [id, u] of uploads) if (Date.now() - u.at > UPLOAD_TTL) uploads.delete(id);
  const type = str(body?.type, 60).toLowerCase();
  const kind = kindOfType(type);
  if (!kind) fail(400, 'Choose a photo (JPG, PNG, WebP), a video (MP4, WebM, MOV) or an audio file (MP3, M4A, WAV).');
  const size = Number(body?.size) || 0;
  const max = MEDIA_KINDS[kind].max;
  if (size > max) fail(400, `That ${kind} is too large (max ${Math.round(max / 1024 / 1024)} MB).`);
  const id = uid();
  const key = crypto.randomBytes(16).toString('hex');
  uploads.set(id, { owner, key, kind, type, at: Date.now(), done: false });
  return { id, kind, ...uploadTarget(id, key) };
}
// The files a new post (or profile photo / library track) names: uploaded by the same person, of an allowed kind.
function claimUploads(ids, owner, kinds) {
  return [...new Set((Array.isArray(ids) ? ids : []).map((x) => str(x, 20)))].map((id) => {
    const u = uploads.get(id);
    if (!u || u.owner !== owner || !kinds.includes(u.kind)) fail(400, 'A file was not uploaded (or the upload expired). Please add it again.');
    if (!r2On && !u.done) fail(400, 'A file is still uploading. Please wait a moment.');
    uploads.delete(id);
    return { id, kind: u.kind, type: u.type, ...(!r2On && { local: true }) };
  });
}

app.post('/api/team/media', requireMember, (req, res) => res.json(startUpload(`m:${req.person.id}`, req.body)));
app.post('/api/admin/media', (req, res) => res.json(startUpload('admin', req.body)));
// Without R2 the browser sends the file here, with the one-time key it was given.
app.put('/api/media/:id', express.raw({ type: () => true, limit: '100mb' }), async (req, res) => {
  const u = uploads.get(req.params.id);
  if (!u || u.done) fail(404, 'This upload link has expired. Please add the file again.');
  if (str(req.query.key, 40) !== u.key) fail(403, 'This upload link is not valid. Please add the file again.');
  if (!Buffer.isBuffer(req.body) || !req.body.length) fail(400, 'The file is empty.');
  if (req.body.length > MEDIA_KINDS[u.kind].max) fail(413, `That ${u.kind} is too large.`);
  await storeLocal(req.params.id, u.type, req.body);
  u.done = true;
  res.json({ ok: true });
});
// Served from R2, or from storage with Range support (needed to seek in videos, and for Safari to play them at all).
app.get('/api/media/:id', async (req, res) => {
  if (!/^[a-f0-9]{16}$/.test(req.params.id)) fail(404, 'Not found.');
  const to = !req.query.l && mediaRedirect(req.params.id);
  if (to) return res.set('Cache-Control', 'public, max-age=3600').redirect(302, to);
  const file = await readLocal(req.params.id);
  if (!file) fail(404, 'Not found.');
  const total = file.buffer.length;
  res.set({ 'Accept-Ranges': 'bytes', 'Cache-Control': 'public, max-age=604800, immutable' }).type(file.type);
  const range = /^bytes=(\d*)-(\d*)$/.exec(req.headers.range || '');
  if (!range || (!range[1] && !range[2])) return res.send(file.buffer);
  const start = range[1] ? Number(range[1]) : Math.max(0, total - Number(range[2]));
  const end = range[1] && range[2] ? Math.min(Number(range[2]), total - 1) : total - 1;
  if (start > end || start >= total) return res.status(416).set('Content-Range', `bytes */${total}`).end();
  res.status(206).set('Content-Range', `bytes ${start}-${end}/${total}`).send(file.buffer.subarray(start, end + 1));
});

const jathaAuthor = () => ({ id: '', name: db.settings.siteName, role: 'Jatha', photo: db.settings.aboutImage || '' });
const memberAuthor = (p) => ({ id: p.id, name: p.name, role: ROLES[p.role] || '', photo: p.photo ? mediaUrl(p.photo, p.photoLocal) : '' });
const authorOf = (post) => (post.personId ? personOf(post.personId) : null);
// Shown on the site: not hidden, and by the jatha or a member who is still active.
const postVisible = (post) => !post.hidden && (!post.personId || (authorOf(post)?.active && !authorOf(post)?.pending));
// Who is looking, for likes: a logged-in account, or this browser's own random id.
function viewerKey(req) {
  const s = sessionOf(req);
  if (s?.role === 'user') return `u:${s.user.id}`;
  if (s?.role === 'member') return `m:${s.person.id}`;
  const device = str(req.headers['x-device'], 64);
  return /^[a-z0-9]{16,64}$/i.test(device) ? `d:${crypto.createHash('sha1').update(device).digest('hex').slice(0, 20)}` : '';
}
const publicPost = (post, viewer = '') => ({
  id: post.id,
  author: post.personId ? memberAuthor(authorOf(post) || { id: post.personId, name: post.authorName || 'Team member' }) : jathaAuthor(),
  caption: post.caption,
  media: post.media.map((m) => ({ id: m.id, kind: m.kind, url: mediaUrl(m.id, m.local) })),
  audio: post.audio && { url: mediaUrl(post.audio.id, post.audio.local), title: post.audio.title, start: post.audio.start || 0 },
  poster: !!post.poster,
  likes: (post.likedBy || []).length,
  liked: !!viewer && (post.likedBy || []).includes(viewer),
  comments: (post.comments || []).length,
  shares: post.shares || 0,
  createdAt: post.createdAt,
});
// What the author and the admin see as well.
// authorOff: by a member who is inactive (or not yet approved), so it isn't on the site even though it isn't hidden.
const ownPost = (post) => ({ ...publicPost(post), hidden: !!post.hidden, authorOff: !post.hidden && !postVisible(post), reports: (post.reports || []).length, bookingId: post.bookingId || '' });
const libraryView = () => db.audioLibrary.map((a) => ({ id: a.id, title: a.title, url: mediaUrl(a.mediaId, a.local) }));

// Music for a post: { libraryId, start } from the library or { id, title, start } for an uploaded file; null for none.
function readAudio(a, owner) {
  let audio = null;
  if (a?.libraryId) {
    const track = db.audioLibrary.find((t) => t.id === str(a.libraryId, 20));
    if (!track) fail(400, 'That music is no longer in the library.');
    audio = { id: track.mediaId, title: track.title, libraryId: track.id, ...(track.local && { local: true }) };
  } else if (a?.id) {
    const file = claimUploads([a.id], owner, ['audio'])[0];
    audio = { id: file.id, title: str(a.title, 80) || 'Music', ...(file.local && { local: true }) };
  }
  if (audio) audio.start = musicStart(a);
  return audio;
}
const musicStart = (a) => Math.max(0, Math.min(3600, Math.round(Number(a?.start) || 0)));
// The kirtan a post is linked to: one the member was assigned to (any booking for the jatha's own posts).
function readBookingId(body, personId) {
  const bookingId = str(body?.bookingId, 20);
  if (bookingId && !db.bookings.some((b) => b.id === bookingId && (!personId || (b.assignees || []).some((x) => x.id === personId)))) fail(400, 'That kirtan was not found.');
  return bookingId;
}
const claimPostMedia = (ids, owner) => claimUploads((ids || []).slice(0, MAX_POST_MEDIA + 1), owner, ['image', 'video']).map(({ type: _, ...m }) => m);

// A new post from the body: { caption, media: [upload ids], audio: { id | libraryId, title, start }, bookingId, poster }.
function readPost(body, owner, personId) {
  const media = claimPostMedia(body?.media, owner);
  if (!media.length) fail(400, 'Add at least one photo or video.');
  if (media.length > MAX_POST_MEDIA) fail(400, `Add up to ${MAX_POST_MEDIA} photos and videos.`);
  const audio = readAudio(body?.audio, owner);
  const bookingId = readBookingId(body, personId);
  return { id: uid(), personId, caption: str(body?.caption, 1000), media, audio, bookingId, poster: body?.poster === true, likedBy: [], shares: 0, reports: [], hidden: false, createdAt: new Date().toISOString() };
}
/* Edits a post from the body: { caption, keep: [its media ids to keep, in order], media: [new upload ids], audio, bookingId? }.
 * audio: { keep: true, title, start } keeps its music (new name / start), null removes it, anything else is new music
 * as in readPost. Likes, shares and the date stay. Returns the files it no longer uses, to remove once saved. */
function editPost(post, body, owner) {
  const keep = [...new Set((Array.isArray(body?.keep) ? body.keep : []).map((x) => str(x, 20)))].map((id) => post.media.find((m) => m.id === id)).filter(Boolean);
  const count = keep.length + (Array.isArray(body?.media) ? body.media.length : 0);
  if (!count) fail(400, 'Keep or add at least one photo or video.');
  if (count > MAX_POST_MEDIA) fail(400, `Add up to ${MAX_POST_MEDIA} photos and videos.`);
  const bookingId = 'bookingId' in (body || {}) ? readBookingId(body, post.personId) : post.bookingId;
  const a = body?.audio;
  const audio = a?.keep && post.audio ? { ...post.audio, title: post.audio.libraryId ? post.audio.title : str(a.title, 80) || post.audio.title, start: musicStart(a) } : readAudio(a, owner);
  const media = [...keep, ...claimPostMedia(body?.media, owner)];
  const unused = post.media.filter((m) => !media.includes(m)).map((m) => ({ id: m.id, local: m.local }));
  if (post.audio && audio?.id !== post.audio.id && !post.audio.libraryId) unused.push({ id: post.audio.id, local: post.audio.local });
  Object.assign(post, { caption: str(body?.caption, 1000), media, audio, bookingId, editedAt: new Date().toISOString() });
  return unused;
}
async function savePostEdit(post, body, owner) {
  const unused = editPost(post, body, owner);
  await save();
  for (const f of unused) await removeMedia(f.id, f.local);
}
// Removes a post and its files (library music stays).
async function dropPost(post) {
  db.posts = db.posts.filter((p) => p !== post);
  await save();
  for (const m of post.media) await removeMedia(m.id, m.local);
  if (post.audio && !post.audio.libraryId) await removeMedia(post.audio.id, post.audio.local);
}

// The same shuffle for every page of one refresh (seed), so paging never repeats or skips a post.
function shuffled(list, seed) {
  let n = seed >>> 0 || 1;
  const rand = () => (n = (Math.imul(n, 1664525) + 1013904223) >>> 0) / 4294967296;
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
const follows = (person, viewer) => !!viewer && (person.followers || []).includes(viewer);

app.get('/api/posts', (req, res) => {
  const member = str(req.query.member, 20);
  const before = str(req.query.before, 40);
  const limit = Math.min(30, Math.max(1, Number(req.query.limit) || 12));
  const viewer = viewerKey(req);
  // The home page feed: posts by the members this viewer follows first, newest first, or shuffled after a refresh (seed).
  if (req.query.feed) {
    const seed = Number(req.query.seed) || 0;
    const offset = Math.max(0, Number(req.query.offset) || 0);
    const followed = new Set(db.people.filter((p) => follows(p, viewer)).map((p) => p.id));
    const newest = db.posts.filter(postVisible).sort((a, b) => b.createdAt.localeCompare(a.createdAt));
    const order = (list) => (seed ? shuffled(list, seed) : list);
    const list = [...order(newest.filter((p) => followed.has(p.personId))), ...order(newest.filter((p) => !followed.has(p.personId)))];
    return res.json({ posts: list.slice(offset, offset + limit).map((p) => publicPost(p, viewer)), more: list.length > offset + limit });
  }
  const list = db.posts
    .filter((p) => postVisible(p) && (!member || p.personId === member) && (!before || p.createdAt < before))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  res.json({ posts: list.slice(0, limit).map((p) => publicPost(p, viewer)), more: list.length > limit });
});
app.get('/api/posts/:id', (req, res) => {
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post || !postVisible(post)) fail(404, 'This post is no longer available.');
  res.json({ post: publicPost(post, viewerKey(req)) });
});
app.get('/api/members/:id', (req, res) => {
  const p = personOf(req.params.id);
  if (!p?.active || p.pending) fail(404, 'This team member was not found.');
  const posts = db.posts.filter((x) => x.personId === p.id && postVisible(x));
  res.json({
    member: {
      ...memberAuthor(p),
      kirtans: db.bookings.filter((b) => b.status === 'completed' && (b.assignees || []).some((a) => a.id === p.id)).length,
      posts: posts.length,
      photos: posts.reduce((t, x) => t + x.media.filter((m) => m.kind === 'image').length, 0),
      videos: posts.reduce((t, x) => t + x.media.filter((m) => m.kind === 'video').length, 0),
      likes: posts.reduce((t, x) => t + (x.likedBy || []).length, 0),
      bio: p.bio || '',
      followers: (p.followers || []).length,
      following: follows(p, viewerKey(req)),
      self: viewerKey(req) === `m:${p.id}`,
    },
  });
});
// Follow (or unfollow) a member, as a logged-in account or as this browser, like likes. Their posts come first in the feed.
app.post('/api/members/:id/follow', async (req, res) => {
  const p = personOf(req.params.id);
  if (!p?.active || p.pending) fail(404, 'This team member was not found.');
  const viewer = viewerKey(req);
  if (!viewer) fail(400, 'Please reload the page and try again.');
  if (viewer === `m:${p.id}`) fail(400, 'You cannot follow yourself.');
  throttle(`follow:${viewer}`, 60);
  const following = !follows(p, viewer);
  p.followers = following ? [...(p.followers || []), viewer] : (p.followers || []).filter((k) => k !== viewer);
  await save();
  if (following) tellNewFollower(p, viewer, sessionOf(req));
  res.json({ followers: p.followers.length, following });
});
// "You have a new follower" on the member's phone: once per follower (so follow / unfollow taps don't repeat it), and
// with one tag, so a few new followers update the same notification instead of piling up.
const followNotified = new Set(); // `${member id}:${follower}`
function tellNewFollower(person, viewer, s) {
  const key = `${person.id}:${viewer}`;
  if (followNotified.has(key)) return;
  followNotified.add(key);
  const who = s?.role === 'user' ? s.user.name : s?.role === 'member' ? s.person.name : 'Someone from the sangat';
  const count = person.followers.length;
  notifyPhone(person.phone, {
    title: 'New follower 🙏',
    body: `${who} started following you. You now have ${count} ${count === 1 ? 'follower' : 'followers'}.`,
    url: `/m/${person.id}`,
    tag: `follow-${person.id}`,
  }).catch(() => {});
}

/* Comments: anyone can read them; writing one needs a login (a customer or team account), so each has a real name.
 * The writer and the post's member can delete a comment; the admin can delete any. */
const MAX_COMMENT = 500;
function commentsView(post, req) {
  const viewer = viewerKey(req);
  const s = sessionOf(req);
  const isAuthor = s?.role === 'member' && post.personId === s.person.id;
  return {
    comments: (post.comments || []).map((c) => {
      const person = c.personId ? personOf(c.personId) : null;
      const shown = person?.active && !person.pending;
      return {
        id: c.id,
        name: person?.name || c.name,
        photo: shown && person.photo ? mediaUrl(person.photo, person.photoLocal) : '',
        memberId: shown ? person.id : '',
        text: c.text,
        at: c.at,
        canDelete: !!viewer && (c.by === viewer || isAuthor),
      };
    }),
    canComment: s?.role === 'user' || s?.role === 'member',
  };
}
const visiblePost = (id) => {
  const post = db.posts.find((p) => p.id === id);
  if (!post || !postVisible(post)) fail(404, 'This post is no longer available.');
  return post;
};
app.get('/api/posts/:id/comments', (req, res) => res.json(commentsView(visiblePost(req.params.id), req)));
app.post('/api/posts/:id/comments', async (req, res) => {
  const post = visiblePost(req.params.id);
  const s = sessionOf(req);
  if (s?.role !== 'user' && s?.role !== 'member') fail(401, 'Please log in to comment.');
  const text = str(req.body?.text, MAX_COMMENT);
  if (!text) fail(400, 'Write a comment first.');
  const viewer = viewerKey(req);
  throttle(`comment:${viewer}`, 20);
  const person = s.role === 'member' ? s.person : null;
  post.comments = [...(post.comments || []), { id: uid(), by: viewer, ...(person && { personId: person.id }), name: (person || s.user).name, text, at: new Date().toISOString() }];
  await save();
  res.status(201).json(commentsView(post, req));
});
app.delete('/api/posts/:id/comments/:cid', async (req, res) => {
  const post = visiblePost(req.params.id);
  const view = commentsView(post, req);
  if (!view.comments.some((c) => c.id === req.params.cid && c.canDelete)) fail(403, 'You cannot delete this comment.');
  post.comments = post.comments.filter((c) => c.id !== req.params.cid);
  await save();
  res.json(commentsView(post, req));
});
app.post('/api/posts/:id/like', async (req, res) => {
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post || !postVisible(post)) fail(404, 'This post is no longer available.');
  const viewer = viewerKey(req);
  if (!viewer) fail(400, 'Please reload the page and try again.');
  throttle(`like:${viewer}`, 120);
  post.likedBy ||= [];
  const liked = !post.likedBy.includes(viewer);
  post.likedBy = liked ? [...post.likedBy, viewer] : post.likedBy.filter((k) => k !== viewer);
  await save();
  res.json({ likes: post.likedBy.length, liked });
});
app.post('/api/posts/:id/share', async (req, res) => {
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post || !postVisible(post)) fail(404, 'This post is no longer available.');
  throttle(`share:${req.ip}:${post.id}`, 5);
  post.shares = (post.shares || 0) + 1;
  await save();
  res.json({ shares: post.shares });
});
app.post('/api/posts/:id/report', async (req, res) => {
  const post = db.posts.find((p) => p.id === req.params.id);
  if (!post || !postVisible(post)) fail(404, 'This post is no longer available.');
  const viewer = viewerKey(req) || `ip:${req.ip}`;
  post.reports ||= [];
  if (!post.reports.some((r) => r.by === viewer)) {
    post.reports.push({ by: viewer, reason: str(req.body?.reason, 300), at: new Date().toISOString() });
    await save();
    alertAdmin('⚠️ A post was reported', `${authorOf(post)?.name || db.settings.siteName}: “${post.caption.slice(0, 60)}”${req.body?.reason ? ` · ${str(req.body.reason, 100)}` : ''}`, '/admin?tab=posts', `post-${post.id}`);
  }
  res.json({ ok: true });
});

// Team member: their posts, the music library and their public profile photo.
const teamPosts = (p) => ({
  posts: db.posts.filter((x) => x.personId === p.id).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(ownPost),
  library: libraryView(),
  photo: p.photo ? mediaUrl(p.photo, p.photoLocal) : '',
  bio: p.bio || '',
  followers: (p.followers || []).length,
  limits: Object.fromEntries(Object.entries(MEDIA_KINDS).map(([k, v]) => [k, v.max])),
  posterAi: posterAiOn,
  backgrounds: backgroundsView(p.id),
});
app.get('/api/team/posts', requireMember, (req, res) => res.json(teamPosts(req.person)));
app.post('/api/team/posts', requireMember, async (req, res) => {
  const p = req.person;
  throttle(`post:${p.id}`, 30);
  db.posts.push(readPost(req.body, `m:${p.id}`, p.id));
  await save();
  res.status(201).json(teamPosts(p));
});
app.put('/api/team/posts/:id', requireMember, async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id && x.personId === req.person.id);
  if (!post) fail(404, 'Post not found.');
  await savePostEdit(post, req.body, `m:${req.person.id}`);
  res.json(teamPosts(req.person));
});
app.delete('/api/team/posts/:id', requireMember, async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id && x.personId === req.person.id);
  if (!post) fail(404, 'Post not found.');
  await dropPost(post);
  res.json(teamPosts(req.person));
});
// About them, on their public profile: who they are, their experience.
app.put('/api/team/bio', requireMember, async (req, res) => {
  req.person.bio = str(req.body?.bio, 600);
  await save();
  res.json(teamPosts(req.person));
});
app.put('/api/team/photo', requireMember, async (req, res) => {
  const p = req.person;
  const old = { id: p.photo, local: p.photoLocal };
  const file = req.body?.id ? claimUploads([req.body.id], `m:${p.id}`, ['image'])[0] : null;
  Object.assign(p, { photo: file?.id || '', photoLocal: !!file?.local });
  await save();
  if (old.id && old.id !== p.photo) await removeMedia(old.id, old.local);
  res.json(teamPosts(p));
});

// Backgrounds and designs team members add for everyone's posters (shared with the whole team).
// kind: 'background' (a picture behind any poster), 'drawn' (a banner design: the app's banners over this picture)
// or 'frame' (a frame design: a PNG with a see-through window where the photo goes).
const POSTER_ART_KINDS = ['background', 'drawn', 'frame'];
const backgroundsView = (viewerId = '') =>
  db.posterBackgrounds.map((b) => ({ id: b.id, title: b.title, kind: b.kind || 'background', url: mediaUrl(b.mediaId, b.local), by: personOf(b.personId)?.name || b.authorName || 'Team member', mine: !!viewerId && b.personId === viewerId }));
app.post('/api/team/poster-backgrounds', requireMember, async (req, res) => {
  const p = req.person;
  throttle(`poster-bg:${p.id}`, 20);
  if (db.posterBackgrounds.length >= 300) fail(400, 'The background library is full. Ask the admin to remove some old ones.');
  const [file] = claimUploads([req.body?.id], `m:${p.id}`, ['image']);
  const kind = POSTER_ART_KINDS.includes(req.body?.kind) ? req.body.kind : 'background';
  db.posterBackgrounds.push({ id: uid(), title: str(req.body?.title, 60) || (kind === 'background' ? 'Background' : 'Design'), kind, mediaId: file.id, ...(file.local && { local: true }), personId: p.id, authorName: p.name, createdAt: new Date().toISOString() });
  await save();
  res.status(201).json(teamPosts(p));
});
app.delete('/api/team/poster-backgrounds/:id', requireMember, async (req, res) => {
  const bg = db.posterBackgrounds.find((b) => b.id === req.params.id && b.personId === req.person.id);
  if (!bg) fail(404, 'You can only remove backgrounds you added.');
  db.posterBackgrounds = db.posterBackgrounds.filter((b) => b !== bg);
  await save();
  await removeMedia(bg.mediaId, bg.local);
  res.json(teamPosts(req.person));
});

// Poster wording, written by the AI (a few per day, to keep the AI cost small).
const posterUses = new Map(); // `${personId}:${date}` -> count
async function posterText(req, res, details) {
  const key = `${req.person.id}:${todayKey()}`;
  if ((posterUses.get(key) || 0) >= 10) fail(429, 'You have made 10 posters today. Please try again tomorrow.');
  posterUses.set(key, (posterUses.get(key) || 0) + 1);
  try {
    res.json({ text: await writePosterText(details) });
  } catch (e) {
    if (e.status === 400) throw e;
    console.error('[sewa] Poster text failed:', e.message);
    fail(400, 'The AI could not write the poster just now. Please try again, or type the wording yourself.');
  }
}
// A Gurpurab on the day comes before Sangrand / Pooranmashi / Dasvin (Katak Pooranmashi is Guru Nanak Dev Ji's Gurpurab).
const gurpurabOn = (date) => (db.gurpurabs || []).filter((g) => g.active && g.date === date).sort((a, b) => isMonthly(a) - isMonthly(b))[0];
const gpOccasion = (g) => (isMonthly(g) ? `${g.name} ${gpKind(g).label}` : `${gpKind(g).label} ${g.name}`);
// For a kirtan they were given.
app.post('/api/team/duties/:id/poster-text', requireMember, async (req, res) => {
  const { booking } = findDuty(req);
  const b = req.body || {};
  const gurpurab = gurpurabOn(booking.date);
  const [start, end] = rangeOf(booking);
  await posterText(req, res, {
    occasion: str(b.occasion, 120) || (gurpurab ? gpOccasion(gurpurab) : ''),
    sewa: booking.serviceName,
    category: booking.categoryName || '',
    venue: str(b.venue, 200) || booking.address,
    memberName: str(b.name, 80) || req.person.name,
    memberFrom: str(b.from, 80),
    date: booking.date,
    start,
    end,
  });
});
// For any program they make a poster of (a samagam, or a kirtan not booked through the site).
app.post('/api/team/poster-text', requireMember, async (req, res) => {
  const b = req.body || {};
  const date = /^\d{4}-\d{2}-\d{2}$/.test(b.date) ? b.date : '';
  const time = (t) => (/^\d{2}:\d{2}$/.test(t) ? t : '');
  const gurpurab = date && gurpurabOn(date);
  await posterText(req, res, {
    occasion: str(b.occasion, 120) || (gurpurab ? gpOccasion(gurpurab) : ''),
    sewa: str(b.program, 80) || 'Kirtan',
    venue: str(b.venue, 200),
    memberName: str(b.name, 80) || req.person.name,
    memberFrom: str(b.from, 80),
    date,
    start: time(b.start),
    end: time(b.end),
  });
});

// Admin: every post (hide, delete, post as the jatha or for a member) and the music library.
const adminPosts = () => ({ posts: [...db.posts].sort((a, b) => b.createdAt.localeCompare(a.createdAt)).map(ownPost), library: libraryView(), backgrounds: backgroundsView(), storage: storageName });
app.get('/api/admin/posts', (_req, res) => res.json(adminPosts()));
app.post('/api/admin/posts', async (req, res) => {
  const personId = str(req.body?.personId, 20);
  if (personId && !db.people.some((p) => p.id === personId && p.active)) fail(400, 'Choose an active team member, or post as the jatha.');
  db.posts.push(readPost(req.body, 'admin', personId));
  await save();
  res.status(201).json(adminPosts());
});
app.delete('/api/admin/posts/:id/comments/:cid', async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id);
  if (!post) fail(404, 'Post not found.');
  post.comments = (post.comments || []).filter((c) => c.id !== req.params.cid);
  await save();
  res.json(commentsView(post, req));
});
app.put('/api/admin/posts/:id', async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id);
  if (!post) fail(404, 'Post not found.');
  await savePostEdit(post, req.body, 'admin');
  res.json(adminPosts());
});
app.patch('/api/admin/posts/:id', async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id);
  if (!post) fail(404, 'Post not found.');
  if (typeof req.body?.hidden === 'boolean') post.hidden = req.body.hidden;
  if (req.body?.clearReports) post.reports = [];
  await save();
  res.json(adminPosts());
});
app.delete('/api/admin/posts/:id', async (req, res) => {
  const post = db.posts.find((x) => x.id === req.params.id);
  if (!post) fail(404, 'Post not found.');
  await dropPost(post);
  res.json(adminPosts());
});
app.post('/api/admin/audio-library', async (req, res) => {
  const title = str(req.body?.title, 80);
  if (title.length < 2) fail(400, 'Give the track a name.');
  const [file] = claimUploads([req.body?.id], 'admin', ['audio']);
  db.audioLibrary.push({ id: uid(), title, mediaId: file.id, ...(file.local && { local: true }), createdAt: new Date().toISOString() });
  await save();
  res.status(201).json(adminPosts());
});
app.delete('/api/admin/audio-library/:id', async (req, res) => {
  const track = db.audioLibrary.find((t) => t.id === req.params.id);
  if (!track) fail(404, 'Track not found.');
  if (db.posts.some((p) => p.audio?.libraryId === track.id)) fail(400, 'Some posts use this music. Delete those posts first.');
  db.audioLibrary = db.audioLibrary.filter((t) => t !== track);
  await save();
  await removeMedia(track.mediaId, track.local);
  res.json(adminPosts());
});

app.delete('/api/admin/poster-backgrounds/:id', async (req, res) => {
  const bg = db.posterBackgrounds.find((b) => b.id === req.params.id);
  if (!bg) fail(404, 'Background not found.');
  db.posterBackgrounds = db.posterBackgrounds.filter((b) => b !== bg);
  await save();
  await removeMedia(bg.mediaId, bg.local);
  res.json(adminPosts());
});

app.use('/api', (_req, _res, next) => next(new HttpError(404, 'Not found.')));

/* ---------------- static (production) ---------------- */

const dist = path.resolve(__dirname, '../dist');
if (fs.existsSync(dist)) {
  app.get(['/sw.js', '/manifest.webmanifest'], (req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(dist, req.path));
  });
  app.use(express.static(dist, { maxAge: '7d', index: false }));
  // Shared post / profile links get a title and picture in WhatsApp and other link previews.
  const page = () => fs.readFileSync(path.join(dist, 'index.html'), 'utf8'); // read each time: a rebuild changes it
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const withPreview = (req, title, text, image) => {
    const origin = `${req.get('x-forwarded-proto')?.split(',')[0] || req.protocol}://${req.get('host')}`;
    const tags = [
      ['og:title', title],
      ['og:description', text],
      ['og:url', origin + req.originalUrl],
      ['og:type', 'article'],
      ...(image ? [['og:image', image.startsWith('http') ? image : origin + image]] : []),
    ].map(([k, v]) => `<meta property="${k}" content="${esc(v)}" />`);
    return page().replace('</head>', `${tags.join('')}<meta name="twitter:card" content="summary_large_image" /></head>`);
  };
  app.get('/p/:id', (req, res) => {
    const post = db.posts.find((p) => p.id === req.params.id);
    if (!post || !postVisible(post)) return res.send(page());
    const who = post.personId ? authorOf(post)?.name : db.settings.siteName;
    const image = post.media.find((m) => m.kind === 'image');
    res.send(withPreview(req, `${who} · ${db.settings.siteName}`, post.caption || 'Gurbani Kirtan sewa', image && mediaUrl(image.id, image.local)));
  });
  app.get('/m/:id', (req, res) => {
    const p = personOf(req.params.id);
    if (!p?.active) return res.send(page());
    res.send(withPreview(req, `${p.name}${ROLES[p.role] ? ` · ${ROLES[p.role]}` : ''}`, `Kirtan photos and videos · ${db.settings.siteName}`, p.photo && mediaUrl(p.photo, p.photoLocal)));
  });
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api')) return next();
    res.sendFile(path.join(dist, 'index.html'));
  });
}

// eslint-disable-next-line no-unused-vars
app.use((err, _req, res, _next) => {
  const status = err.status || (err.type === 'entity.parse.failed' ? 400 : 500);
  if (status >= 500) console.error(err);
  res.status(status).json({ error: status >= 500 ? 'Server error. Please try again.' : err.message });
});

/* ---------- Gurpurab: Prakash / Jyoti Jot / Shaheedi days ---------- */

const gpImageUrl = (imgId) => `/api/gurpurab-images/${imgId}`;
const gpKind = (g) => GURPURAB_KINDS[g.kind] || GURPURAB_KINDS.prakash;
const upcomingGurpurabs = () =>
  (db.gurpurabs || []).filter((g) => g.active && g.date >= todayKey()).sort((a, b) => a.date.localeCompare(b.date));
const publicGurpurab = (g) => ({
  id: g.id,
  kind: g.kind,
  kindLabel: gpKind(g).label,
  kindGurmukhi: gpKind(g).gurmukhi,
  monthly: isMonthly(g),
  name: g.name,
  gurmukhi: g.gurmukhi,
  date: g.date,
  images: (g.images || []).map(gpImageUrl),
});

// "One month to go" goes out at 10 AM, one calendar month before the day; for Sangrand, Pooranmashi and Dasvin
// (every month) three days before.
const MONTHLY_NOTICE_DAYS = 3;
const noticeAt = (g) => {
  const day = new Date(`${g.date}T10:00:00`);
  return (isMonthly(g) ? subDays(day, MONTHLY_NOTICE_DAYS) : subMonths(day, 1)).getTime();
};
// The monthly days read "Katak Pooranmashi"; Gurpurabs "Prakash Purab — Sri Guru Nanak Dev Ji".
const gpTitle = (g) => (isMonthly(g) ? `${g.name} ${gpKind(g).label}` : `${gpKind(g).label} — ${g.name}`);
const NOTICE_GRACE = 3 * 24 * 60 * 60 * 1000; // still send if the server was asleep at that moment

async function sendGurpurabNotice(g) {
  const date = g.date;
  const days = Math.round((new Date(`${date}T00:00:00`) - new Date(`${todayKey()}T00:00:00`)) / 86400000);
  const when = format(new Date(`${date}T00:00:00`), 'EEEE, d MMMM');
  const sent = await notifyEveryone({
    title: `🙏 ${gpTitle(g)}`,
    body: `${when}${days > 1 ? ` · ${days} days to go` : days === 1 ? ' · tomorrow' : ''}. Book Gurbani Kirtan sewa for the ${isMonthly(g) ? gpKind(g).label : 'Gurpurab'}.`,
    url: `/?gurpurab=${encodeURIComponent(g.id)}`,
    tag: `gp-${g.id}-${date}`,
    ...(g.images?.[0] && { image: gpImageUrl(g.images[0]) }),
  });
  const current = db.gurpurabs.find((day) => day.id === g.id);
  if (current?.date === date) {
    current.noticeSentFor = date;
    current.noticeSentAt = new Date().toISOString();
    current.noticeDevices = sent;
    await save();
  }
  return sent;
}

async function sendGurpurabNotices() {
  const now = Date.now();
  for (const g of upcomingGurpurabs()) {
    if (g.noticeSentFor === g.date) continue;
    const at = noticeAt(g);
    // SGPC can release a date after its usual reminder time.
    const imported = g.jantriUpdatedOn ? new Date(`${g.jantriUpdatedOn}T00:00:00`).getTime() : 0;
    if (now >= at && now < Math.max(at, imported) + NOTICE_GRACE) await sendGurpurabNotice(g);
  }
}

let jantriCheck;
function updateJantri(force = false) {
  jantriCheck ||= (async () => {
    const checked = await refreshJantri(db, todayKey(), { force });
    const advanced = applyJantriDates(db, todayKey());
    if (checked || advanced) await save();
  })().finally(() => { jantriCheck = undefined; });
  return jantriCheck;
}

async function checkGurpurabDays() {
  if (topUpMonthlyDays(db)) await save();
  await updateJantri();
  await sendGurpurabNotices();
}

// Team reminders: checked every minute (the keep-alive below keeps the server awake for this).
const checkGurpurabs = () => checkGurpurabDays().catch((e) => console.error('[sewa] Gurpurab maintenance failed:', e));
setInterval(() => {
  sendReminders().catch((e) => console.error('[sewa] Reminders failed:', e));
  checkGurpurabs();
}, 60 * 1000);
sendReminders().catch(() => {});
checkGurpurabs();

// Free hosting plans put the site to sleep when idle. Render sets RENDER_EXTERNAL_URL itself;
// on other hosts set KEEP_ALIVE_URL to the public address. KEEP_ALIVE=off disables it.
const keepAliveUrl = process.env.KEEP_ALIVE_URL || process.env.RENDER_EXTERNAL_URL;
if (keepAliveUrl && process.env.KEEP_ALIVE !== 'off') {
  setInterval(() => fetch(`${keepAliveUrl.replace(/\/$/, '')}/api/health`).catch(() => {}), 10 * 60 * 1000);
  console.log(`[sewa] Keep-alive ping every 10 min → ${keepAliveUrl}/api/health`);
}

// Express 5 calls this with an error too when the server cannot start.
app.listen(PORT, (err) => {
  if (!err) return console.log(`[sewa] Running on http://localhost:${PORT}`);
  if (err.code === 'EADDRINUSE') {
    console.error(`[sewa] Port ${PORT} is already used by another program. Start with a different one, e.g.  PORT=3000 npm start`);
    process.exit(1);
  }
  throw err;
});
