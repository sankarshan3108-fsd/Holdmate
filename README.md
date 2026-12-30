# HoldMate — Lock Smart, Travel Light.

> **India's first smart mobile cloakroom platform** (Coimbatore, Tamil Nadu — 15 km operating zone centered on Coimbatore Junction).  
> Doorstep luggage pickup, tamper-evident sealed lockers on electric/patrol mobile units, live GPS radar tracking, Razorpay UPI/Card payments, QR & 4-digit OTP handover, immutable audit & webpage telemetry logging, and real-time 3-portal synchronization across Customer, Captain, and Admin portals.

---

## Table of Contents

1. [System Architecture](#1-system-architecture)
2. [Quick Start & Commands](#2-quick-start--commands)
3. [Environment Variables (`server/.env`)](#3-environment-variables-serverenv)
4. [Test / Demo Accounts](#4-test--demo-accounts)
5. [All Pages & Frontend Features](#5-all-pages--frontend-features)
6. [UI/UX, Unified Theme System & Navigation](#6-uiux-unified-theme-system--navigation)
7. [Immutable Audit Ledger & Client Telemetry](#7-immutable-audit-ledger--client-telemetry)
8. [Real-Time 3-Portal Sync & Admin Superior Control](#8-real-time-3-portal-sync--admin-superior-control)
9. [Pricing, Geofencing & Locker Allocation](#9-pricing-geofencing--locker-allocation)
10. [Razorpay Payments, Webhooks & Refunds](#10-razorpay-payments-webhooks--refunds)
11. [Complete REST API Reference](#11-complete-rest-api-reference)
12. [Socket.IO Events & Rooms](#12-socketio-events--rooms)
13. [Data Models & Offline Fallbacks](#13-data-models--offline-fallbacks)
14. [Security & Compliance](#14-security--compliance)
15. [Project Directory Structure](#15-project-directory-structure)
16. [Verification & Test Coverage](#16-verification--test-coverage)
17. [Remaining Production / External Setup](#17-remaining-production--external-setup)

---

## 1. System Architecture

| Layer | Technology | Details |
| --- | --- | --- |
| **Frontend** | Vanilla HTML5, CSS3, ES6+ JS | Zero build step; modular scripts under `js/`, unified design tokens in `css/style.css` |
| **Real-Time Client** | Socket.IO Client (`/socket.io/socket.io.js`) | Live vehicle GPS pings, cross-portal booking status updates, admin broadcasts & telemetry alerts |
| **Backend Server** | Node.js (≥ 18), Express 4, HTTP + Socket.IO 4 | Serves both static web portals and `/api/*` REST endpoints from `http://localhost:5000` |
| **Database** | MongoDB Atlas (Mongoose 8) | Primary persistent store with automatic in-memory (`memStore.js`) + NDJSON audit log fallback when disconnected |
| **Maps & Routing** | Leaflet + OpenStreetMap + OSRM + Nominatim | Lazy-loaded radar map, road routing, reverse geocoding, 15 km Coimbatore geofence |
| **Payments** | Razorpay REST v1 + HMAC-SHA256 | Live order/verify/webhook/refund flow + simulated dev checkout fallback |
| **Security** | Helmet CSP, CORS, Zod, JWT (`httpOnly`), bcryptjs, `express-rate-limit` | Strict schema validation on every endpoint, zero inline `on*=` attributes, OTP/password hashing |

---

## 2. Quick Start & Commands

Requires **Node.js 20.19+** (Mongoose 9; also uses native `fetch` and `node --test`).

```powershell
# 1. Install backend dependencies
cd server
npm install

# 2. Configure environment
copy .env.example .env
# Edit server/.env with MONGODB_URI and JWT_SECRET (32+ chars)

# 3. Optional: seed MongoDB Atlas with test users, fleet, lockers & demo booking HM-4821
npm run seed

# 4. Run development server (with nodemon auto-restart) or standard start
npm run dev
# or
npm start
```

Open **http://localhost:5000** in a modern browser.

> **Important on Geolocation:** Browser `navigator.geolocation` requires `http://localhost` or `https://`. Access via `http://localhost:5000` rather than `file://`.

### Utility Scripts (run inside `server/`)

| Command | Purpose |
| --- | --- |
| `npm run dev` | Start server with `nodemon --watch src src/index.js` |
| `npm start` | Start server (`node src/index.js`) |
| `npm run seed` | Seed MongoDB with test users, fleet (`HM-01`, `HM-02`, `HM-A2`, `HM-B4`, `HM-T1`), lockers, and booking `HM-4821` |
| `npm run sms:check` | Verify Message Central SMS credentials without sending an SMS |
| `npm run lint` | Run `scripts/lint.js` syntax + `debugger` check across all 75 `.js` files |
| `npm test` | Run full Node test suite (`node --test test/*.test.js`) |

---

## 3. Environment Variables (`server/.env`)

Loaded in `server/src/config/env.js`:

| Variable | Required | Default / Notes |
| --- | --- | --- |
| `PORT` | No | `5000` |
| `NODE_ENV` | No | `development` (`production` disables `/api/auth/quick-role` and `SMS_PROVIDER=console`) |
| `ENABLE_QUICK_ROLE` | No | Off unless `true`. Turns on the demo role switch in development, and only for the three demo staff numbers. Never works in production. |
| `RESEND_API_KEY`, `EMAIL_FROM`, `ADMIN_ALERT_EMAIL` | Optional | Transactional email notifications via Resend (`server/src/services/email.service.js`) |
| `PUBLIC_BASE_URL` | Optional | Public HTTPS origin used for email links and production warnings (`https://holdmate.in`) |
| `MONGODB_URI` | Yes (for Atlas) | MongoDB connection URI starting with `mongodb://` or `mongodb+srv://` |
| `JWT_SECRET` | Yes | Random string, minimum 32 characters |
| `HUB_LAT`, `HUB_LNG` | No | `10.9965`, `76.9667` (Coimbatore Junction) |
| `SERVICE_RADIUS_KM` | No | `15` |
| `CORS_ORIGINS` | No | Comma-separated origins (default `http://localhost:5500,http://127.0.0.1:5500`) |
| `SMS_PROVIDER` | No | `console` \| `messagecentral` \| `msg91` \| `fast2sms` |
| `MC_AUTH_TOKEN` | If `messagecentral` | Message Central auth token (preferred over `MC_CUSTOMER_ID` + `MC_KEY`) |
| `MC_CUSTOMER_ID`, `MC_KEY` | Fallback `messagecentral` | Used when `MC_AUTH_TOKEN` is empty |
| `MSG91_AUTH_KEY`, `MSG91_TEMPLATE_ID` | If `msg91` | Requires TRAI DLT registration in India |
| `FAST2SMS_API_KEY` | If `fast2sms` | Fast2SMS API key |
| `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` | Optional | Live/Test Razorpay keys (`rzp_test_holdmate` / `holdmate_test_secret` trigger simulated dev gateway) |
| `RAZORPAY_WEBHOOK_SECRET` | Optional | Required to verify incoming `/api/payments/razorpay/webhook` signatures |
| `CLOUDINARY_CLOUD_NAME`, `CLOUDINARY_API_KEY`, `CLOUDINARY_API_SECRET` | Optional | Cloud image hosting; falls back to local `server/uploads/` disk storage |
| `REDIS_URL` | Optional | Enables Redis store for rate limiting and horizontal Socket.IO adapter scaling |

---

## 4. Test / Demo Accounts

Available via seeded MongoDB (`npm run seed`), the in-memory fallback (`memStore.js` and `memFleet.js`) or SMS OTP (`SMS_PROVIDER=console` prints the code in the server terminal). `POST /api/auth/quick-role` only works with `ENABLE_QUICK_ROLE=true` in development, for these demo numbers:

| Role | Name | Phone | Email | Password / Access | Assigned Assets / Portal |
| --- | --- | --- | --- | --- | --- |
| `admin` | HoldMate Admin / Operations | `9000000001` (`9876543210`) | `ops@holdmate.in` (`admin@holdmate.in`) | 1-Click Demo button or OTP | `/admin.html` |
| `captain` | Captain R. Kumar | `9000000002` | `kumar@holdmate.in` | 1-Click Demo button or OTP | `HM-01` (Van), `HM-T1` (Truck) → `/captain.html` |
| `captain` | Captain S. Priya | `9000000003` | `priya@holdmate.in` | 1-Click Demo button or OTP | `HM-B4` (Bike), `HM-A2` (Auto) → `/captain.html` |
| `customer` | Demo Traveler | `9000000009` | `traveler@holdmate.in` | Sign in / OTP | `/dashboard.html`. Demo booking `HM-4821` is public on the tracking page only; customers no longer see it in their own bookings. |

---

## Roles, permissions and settings (2026 redesign)

### Who can do what
Every rule below is enforced by the server (`server/src/middleware/auth.js`, the route table in `server/src/routes/index.js` and the controllers). The pages only hide what the API would refuse anyway.

| Role | Signs in at | Can | Cannot |
| --- | --- | --- | --- |
| Customer | `/login.html` (mobile OTP or email and password), lands on `/dashboard.html` | Book, see and track **their own** bookings, pay, change drop-off, cancel within the window, get receipts, review delivered trips | Open anyone else's booking (`403`), any `/api/admin/*` or `/api/captain/*` route (`403`), fleet lists (`/api/vehicles`, `403`) |
| Captain | `/login.html?staff=1` with their mobile number, lands on `/captain.html` | See **only jobs on vehicles assigned to them**, upload seal photos, move a job one step at a time, hand over with OTP or QR, share their vehicle's location | See other captains' jobs, act on them or move their vehicles (`403`), see prices, use any admin route (`403`) |
| Admin | `/login.html?staff=1`, lands on `/admin.html` | Everything: bookings (assign, status, reschedule, cancel and refund, unlock handover, verify UPI, message), fleet and lockers, people and roles, settings, coupons and campuses, activity log | Change **their own** role, or remove the last admin |

- After signing in, admins always go to `admin.html` and captains to `captain.html`, whatever page they started from.
- Admins add a captain or another admin from **People** with a name and mobile number. That person then signs in with an SMS code. **Make captain**, **Make admin** and **Remove … role** change roles; removing a captain role also unassigns their vehicles.
- A captain is linked to vehicles in **Fleet and lockers** (each vehicle has one captain). A captain's console shows only bookings on their vehicles.
- Other people's bookings return `403` (the booking ID itself is already public on the tracking page, so this reveals nothing new); unknown IDs return `404`.
- Campus revenue is only returned to admins; the public campus page gets counts.

### Business settings (admin, Settings)
Stored in MongoDB (one `settings` document, key `global`); without a database they live in memory. The values in `server/src/config/pricing.js` and `SERVICE_RADIUS_KM` are the defaults.

| Setting | Used by |
| --- | --- |
| Prices: base, per km, per hour (first day and after), free kg, per extra kg, event base and per bag, scheduled and express factors | Every server quote and booking price (`pricing.service.js`), and the homepage FAQ text |
| The four weight ranges: weight and bag limit per range, and the vehicle each gets | The server's vehicle choice (`settings.vehicleFor`), the weight choices on the homepage and the dashboard (labels and "from ₹X" sample loads) |
| Service radius around Coimbatore Junction | Zone checks on quotes, bookings and changes, plus "within N km" text |
| Shortest and longest hold | Schedule checks on quotes, bookings and changes |
| Free-cancellation window | Customer cancel and change rules, plus the dashboard text |

- Saving runs `PUT /api/admin/settings`. The server validates the values, writes an audit-log entry with before and after, and broadcasts `settings:updated` so open dashboards re-price at once. **Reset to defaults** runs `POST /api/admin/settings/reset`.
- `GET /api/settings` is public and is what `js/ranges.js` reads.
- Prices are always calculated on the server, and bookings keep the price they were made at.

### Production safety (`NODE_ENV=production`)
- No in-memory fallback: if MongoDB is unreachable, every API call except `/api/health` answers `503` until it reconnects (`server/src/middleware/requireDb.js`). The demo users in `memStore.js` are never returned or created.
- Start-up never creates the demo accounts (`9000000001`...) or demo vehicles, even on an empty database. `npm run seed` refuses to run.
- `/api/auth/quick-role` is off, and `/styleguide.html` (sample data) is not served.
- Admins come from the database: `npm run make-admin -- <phone> "Name"` creates or promotes one (phone only, no password). They sign in at `/login.html?staff=1` with an SMS code. Captains are added from the admin console (People), given a vehicle in Fleet, and sign in the same way.
- An empty `settings` collection means today's prices and limits from `server/src/config/pricing.js`; the document is only written when an admin saves Settings.

### Live updates (Socket.IO)
`js/live.js` joins the signed-in user's rooms (`portal:join`), and the dashboard also follows one booking (`track:join`).
- **When an admin assigns, reschedules, cancels or changes status,** the assigned captain's console and the customer's dashboard update without a refresh.
- **When a captain changes status or shares location,** the admin console, the customer's dashboard and the live tracking map update.
- **When an admin changes settings,** every open dashboard re-prices.
- **When an admin sends a broadcast,** it shows as a toast; a regenerated handover OTP is saved for the customer.

### Tests
`npm test` runs everything. Besides the unit tests:
- **`test/permissions.test.js`:** starts the real server in memory mode and checks over HTTP that signed-out users get `401`, customers and captains get `403` on every admin route, customers get `403` on other people's bookings, and captains get `403` on other captains' jobs and vehicles.
- **`test/production_guard.test.js`:** checks the production rules above (no demo users, no demo seeding, `503` without the database, default settings).
- **`test/e2e_flow.test.js`:** runs the full flow over HTTP and Socket.IO. A customer books, the admin assigns a vehicle, the captain uploads a seal photo, moves through each step and shares location, a wrong OTP is refused and the right one delivers, and the customer sees each step live. It also covers admin reschedule and cancel reaching the captain and customer, and a settings change re-pricing the quote.

`test/helpers/server.js` starts that server with no database, Redis or external services, and reads login codes from the console SMS provider.

---

## 5. All Pages & Frontend Features

### Landing Page (`index.html` + `js/main.js` + `js/booking.js`)
- **Preloader & Animated Hero:** HoldMate wing logo draw animation, kinetic typography (`Lock Smart, Travel Light.`), particle network canvas, live moving van telemetry preview card, and primary **"Book Smart Locker"** CTA.
- **How It Works:** Scroll-pinned route SVG that draws along your scroll position alongside a synchronized phone screen walkthrough.
- **Services Drawer & Fleet Showcase:** Interactive service detail slide-in drawer (`Pickup & delivery`, `Store & hold`, `Express`, `Events & weddings`) and animated HoldMate Bike / Auto / Van / Truck fleet cards.
- **Live Fleet Locker Bay (`#lockers`):** Interactive 20-locker grid (`A1`–`D5`) polling `GET /api/vehicles/HM-01/lockers` every 15 seconds (with fallback simulation when offline).
- **Live Fleet GPS Radar & Quick Track (`#gps`):** Inline `#home-track-form` querying `GET /api/track/:bookingId` directly from the homepage, plus direct deep-link to the member radar map.
- **Pricing Calculator (`#pricing`):** Live distance, duration, bag, and weight sliders with Scheduled (`−15%`), Standard, and Express (`+50%`) toggles and auto-suggested vehicle tier.
- **3-Step Booking Modal (`#booking`):** Place autocomplete from `/api/places` + browser GPS reverse-geocoding, zone checks, server-recalculated quote, OTP/Auth gate if logged out, and confirmation ticket with Copy ID, Track Live (`/dashboard.html?id=...#gps`), Razorpay trigger, and WhatsApp share.
- **Partner Enquiry Form, Coimbatore Testimonials & FAQ:** Submits partner enquiries to `POST /api/partners` with rate limiting and audit recording.

### Authentication (`login.html` + `js/auth.js`)
- Supports **Sign In** (email/phone + password), **Create Account** (name, email, phone, gender, password), and URL modal/tab deep-linking (`?tab=login|signup`, `?redirect=/...`).
- **Role-Aware Routing:** Automatically redirects logged-in users to their role home (`admin` → `/admin.html`, `captain` → `/captain.html`, `customer` → `/dashboard.html`) unless an explicit relative `?redirect=/...` path is specified (open-redirect guarded via `safeRedirectPath()`).

### Customer Member Portal (`dashboard.html` + `js/dashboard.js` + `js/gps.js` + `js/qr.js`)
- **Visible Section Tabs + Hover/Touch Sidebar:** Synchronized `.dash-tabs` (`My Bookings & Lockers`, `Book New Locker`, `Live GPS Radar`, `Safety & Concierge`) plus full hash/query deep-link handling (`#my-bookings`, `#book`, `#gps`, `#support`, `?id=<BOOKING_ID>`).
- **Booking Cards (`renderBookingCard`):**
  - Status badges (`paid`, `refunded`, `refund_pending`, `failed`, `pending`, `cancelled`), 5-step progress stepper (`Confirmed → Dispatched → In Locker → On The Way → Delivered`), and cancellation explanation banner.
  - Real pickup/drop details, assigned locker & vehicle, tamper-proof seal tag, **real assigned captain name/phone**, **sessionStorage-backed secret Handover OTP**, and attached **seal/luggage photo thumbnails** (`b.photos`).
  - **Digital Handover QR Pass (`js/qr.js`):** Renders an ISO/IEC 18004 SVG QR code (`HM.qrSvg`) inside a theme-aware modal with booking ID, locker, vehicle, and handover OTP.
  - **Razorpay Payment, WhatsApp Notification & Non-Blocking Cancellation:** Uses `HM.confirm(...)` modals and `/api/bookings/:id/cancel` with automatic Razorpay refund on paid online bookings.
- **Live GPS Radar (`js/gps.js`):** Leaflet map showing Coimbatore hub, 15 km geofence circle, OSRM road route (straight-line fallback), real-time Socket.IO van tracking (`vehicle:location`), and route presets.

### Captain Dispatch Portal (`captain.html` + `js/captain.js`)
- 1-Click Demo Login (`Capt. R. Kumar` / `Capt. S. Priya`) and standard phone/password auth.
- Live Socket.IO connection indicator (`#captain-sync-pill`) and real-time operations broadcast alert banner (`#captain-admin-banner`).
- **Pure Execution Job Cards:** Lists assigned vehicles and active/today's bookings (customer prices/invoices intentionally stripped from captain payload for privacy).
- **Stepwise Dispatch Progression:** `booked → picked_up → in_locker → on_the_way → arrived`.
- **Seal Photo Upload:** Upload JPEG/PNG/WebP seal verification photos (`POST /api/upload` or `POST /api/captain/bookings/:id/photos`) with magic-byte & size validation.
- **Live GPS Broadcaster:** Streams captain GPS coordinates (`navigator.geolocation` or simulated route ping) to `POST /api/vehicles/:id/location`.
- **4-Digit OTP Handover Verification:** Verifies customer OTP against bcrypt hash (`POST /api/captain/bookings/:id/handover`), locking after 5 failed attempts until Admin unlocks, and auto-releasing the locker slot on completion.

### Admin Operations & Intelligence Portal (`admin.html` + `js/admin.js`)
- **Overview KPIs:** Bookings breakdown, today's volume, total booked value, locker occupancy (`free` / `holding` / `out_for_delivery`), active vehicles, and registered users.
- **Live Cross-Portal Alerts Panel & Broadcast Console:** Instant toast + notification drawer (`#admin-alerts-panel`) fed by `admin:alert` events, plus **Broadcast Modal** (`POST /api/admin/broadcast`) to push high-priority banners to All Users, Customers, Captains, a specific Booking, or a specific User.
- **Live Dispatched Bookings & Superior Controls:**
  - Search, status/date filter, pagination, **Reassign Vehicle/Locker** (`PATCH /api/admin/bookings/:id/assign`), **Superior Status Override + Optional Refund** (`PATCH /api/admin/bookings/:id/status`), and **Unlock Locked Handover / Regenerate OTP** (`POST /api/admin/bookings/:id/unlock-handover`).
  - **Inspect Full Timeline Modal:** Opens `GET /api/admin/bookings/:id/full` combining full status history, photos, payment/refund metadata, and every audit log event tied to that booking.
- **Fleet & Lockers / Captains Roster / Partner Enquiries Tabs:** Full CRUD (`create`, `update`, `delete` with safety guards against deleting vehicles with active bookings) + `HM.confirm` dialogs.
- **Users & Bookings Directory:** Searchable/role-filterable user directory (`GET /api/admin/customers`) with per-user login/booking counts, spend totals, and **"Full Trail"** modal (`GET /api/admin/customers/:id/logs`).
- **Full Audit & Activity Logs Explorer:** Real-time Socket.IO log stream, filter by `category`, `source` (`server`, `client`, `webhook`, `socket`, `system`), `severity`, `bookingId`, `userId`, `sessionId`, date range, JSON detail inspector (`before`/`after` diffs + metadata), and one-click **CSV / JSON download** (`GET /api/admin/logs/export`).

### Legal Center (`legal.html`) & Friendly 404
- Covers **Terms of Service**, **Privacy Policy**, **Refunds & Cancellations**, **Luggage Protection & Claims** (up to ₹10,000), and **Prohibited Items** — styled with HoldMate's Dark/Light tokens and sticky theme toggle.
- Unmatched non-API browser routes serve a styled HoldMate 404 page; unmatched `/api/*` routes return structured JSON `404`.

---

## 6. UI/UX, Unified Theme System & Navigation

### 2026 redesign: the illustrated design system

The site is being rebuilt page by page in the warm, illustrated Coimbatore style. Redesigned pages use:

- **`css/hm.css`**: the one shared design system (colour tokens `#017869` / `#1DB9A0`, Fraunces + Karla + Caveat, header and footer, buttons, fields, weight choices, panels, notices, status badges, tables, tabs, tracking facts and progress, empty states, toasts and the illustrated page header). Each page adds only a small layout file (for example `css/home.css`).
- **`assets/scene-strip.svg`** and **`assets/empty-bags.svg`**: the shared header illustration and empty-state drawing.
- **`js/ui.js`**: toasts, sticky header, mobile menu, signed-in account links.
- **`js/ranges.js`**: the four weight ranges and which vehicle each one gets (bike up to 15 kg, auto 15 to 80 kg, van 80 to 250 kg, truck above).
- **`js/quote.js`**: the shared booking logic (places, pickup and drop-off times, one server quote per weight range, the hand-off to the dashboard and bag tracking). Pricing is never calculated in the browser.
- **`/styleguide.html`** (not indexed): every component on one page, for checking the look.

Pages not yet redesigned still use `css/style.css` and `js/theme.js` until their phase is done.

- **Unified Design Tokens (`css/style.css` + `js/theme.js`):**
  - Prevents FOUC by applying `data-theme` (`dark` default, persisted under `hm_theme` in `localStorage`) before paint.
  - Consistent Mint/Emerald (`#24D3B5`, `#16B599`, `#12A58C`, `#10B981`) on Black (`#000000`, `#060A10`) in Dark Mode, and Deep Emerald (`#0A6B5B`, `#0D7A68`) on White (`#FFFFFF`) in Light Mode across all 6 pages + modals.
  - Emits `hm:themechange` event so maps and widgets adapt dynamically.
- **Non-Blocking Dialogs (`js/api.js`):** Theme-aware `HM.confirm(...)` modal replaces browser-blocking `confirm()` dialogs on Dashboard and Admin pages (supports `Escape`, scrim click, focus, and danger states).
- **Session OTP Persistence:** `HM.saveSessionOtp` persists newly issued handover OTPs in `sessionStorage` (`hm_session_otps`) during the active browser session and clears them automatically on `HM.auth.logout()`.
- **Responsive Wrapping Headers:** `.dash-nav`, `.portal-nav`, and `.admin-nav` wrap gracefully across mobile, tablet, and desktop viewports with direct cross-links back to `/` and between portals.

---

## 7. Immutable Audit Ledger & Client Telemetry

Built for permanent accountability — **nothing is silently lost or purged**:

1. **Immutable `AuditLog` Model (`server/src/models/AuditLog.js`):**
   - Mongoose hooks block `updateOne`, `updateMany`, `findOneAndUpdate`, `deleteOne`, `deleteMany`, and `findOneAndDelete` at the schema level (`immutable: true`).
   - Captures `eventId`, `occurredAt`, `source`, `category`, `action`, `severity`, `message`, `actor` (`userId`, `name`, `email`, `phone`, `role`), `target`, `bookingId`, `vehicleCode`, `sessionId`, `request` (`requestId`, `method`, `path`, `statusCode`, `durationMs`, `ip`, `userAgent`, `origin`), `page`, `changes` (`before`/`after`), and `metadata`.
2. **Permanent GPS History (`server/src/models/LocationPing.js`):**
   - Retains all vehicle `LocationPing` coordinates permanently (startup drops any legacy 7-day `at_1` TTL index).
3. **Secret Sanitization & Offline NDJSON Resilience (`server/src/services/audit.service.js`):**
   - Recursively redacts sensitive keys (`password`, `token`, `otp`, `otpHash`, `signature`, `secret`, `authorization`, `cookie`) before persistence or broadcast.
   - Buffers/writes events to `server/logs/audit-events.ndjson` when MongoDB is disconnected and flushes pending events via `audit.flushPending()` when DB reconnects.
4. **Automatic HTTP Request Auditing (`server/src/middleware/auditRequest.js`):**
   - Automatically records all `/api/*` requests, response status codes, durations, errors, actors, and associated `bookingId`s (without double-logging telemetry ingestion).
5. **Client Webpage Activity Tracker (`js/telemetry.js` + `server/src/controllers/telemetry.controller.js`):**
   - Included across **all pages** (`index.html`, `login.html`, `dashboard.html`, `captain.html`, `admin.html`, `legal.html`).
   - Tracks `client.page_view`, `client.page_exit` (dwell time + max scroll %), clicks, tab switches, form submissions, selection changes, JS errors (`window.onerror`, `unhandledrejection`), queued in `localStorage`, flushed in batches to `POST /api/telemetry/batch` (including `navigator.sendBeacon` `text/plain` support on page unload).

---

## 8. Real-Time 3-Portal Sync & Admin Superior Control

Engineered via `server/src/services/realtime.js`:

- **Targeted Socket Rooms:**
  - Customers join `user:<userId>`, `role:customer`, and `booking:<bookingId>`.
  - Captains join `captain:<userId>`, `role:captain`, and `vehicle:<code>` for their assigned vehicles.
  - Admins join `admin:logs`, `admin:all`, and `role:captain`.
- **`emitSync(...)` Fan-Out:** Whenever a booking is created, paid, assigned, photo-uploaded, status-updated, overridden, handover-verified, handover-unlocked, or cancelled — or when a captain moves GPS — `realtime.emitSync` pushes synchronized payloads (`sync:update` + specific `sync:*` events) to the affected Customer, Captain/Vehicle, and Admin simultaneously, plus emits live `admin:alert` notices to Admin Operations.
- **Admin Broadcasts:** Admins can push live banners (`admin:notice`) across all connected clients or targeted roles/bookings/users.

---

## 9. Pricing, Geofencing & Locker Allocation

Defined authoritatively on the server in `server/src/config/pricing.js` & `server/src/services/pricing.service.js`:

- **Zone:** 15 km radius (`SERVICE_RADIUS_KM`) around Coimbatore Junction (`10.9965, 76.9667`); validated server-side via Haversine (`server/src/utils/geo.js`). Road distance estimated at `haversine × 1.3`.
- **Rates (₹):**
  - Base fee: `₹49` + `₹9/km` + `₹6/hour` (first 24h) + `₹3/hour` (after 24h) + `₹3/kg` over `5 kg` free allowance.
  - Multipliers: `standard` (`×1.0`), `scheduled` (`×0.85`), `express` (`×1.5`), `store` (no distance fee), `events` (`₹1,499 + ₹20/bag`).
  - Limits: `1–48` hours, up to `100` bags, `1000` kg; free cancellation up to `60` minutes before pickup.
- **Vehicle Tier Selection:**
  - `bike` (2 lockers), `auto` (8 lockers), `van` (20 lockers), `truck` (48 lockers).
  - `claimLocker()` (`server/src/services/booking.service.js`) uses **time-window overlap checks** (`pickupTime` + `holdHours`) so future reservations do not lock physical lockers prematurely today, and `releaseLocker()` scopes release to the owning `bookingId`.
- **Booking & Seal IDs (`server/src/utils/ids.js`):** 6-char alphanumeric `HM-XXXXXX` booking IDs (backward-compatible with legacy `HM-XXXX` IDs like `HM-4821`) and `HM-SEAL-XXXXX` seal numbers.

---

## 10. Razorpay Payments, Webhooks & Refunds

Handled by `server/src/controllers/payment.controller.js` & `server/src/services/razorpay.service.js`:

- **Order Creation (`POST /api/payments/create-order`):** Always derives `amountPaise` server-side from the stored booking quote (`price.total`). Uses live Razorpay REST v1 (`https://api.razorpay.com/v1/orders`) when configured with real keys, or generates simulated dev orders (`order_sim_*`, `isTest: true`) in development.
- **Verification (`POST /api/payments/verify`):** Enforces timing-safe HMAC-SHA256 verification (`orderId|paymentId` signed with `RAZORPAY_KEY_SECRET`) for live orders, prevents amount tampering or paying cancelled/delivered bookings, updates `booking.payment`, and broadcasts `sync:payment`.
- **Webhooks (`POST /api/payments/razorpay/webhook`):** Uses raw JSON body middleware (`server/src/index.js`) and timing-safe HMAC verification against `RAZORPAY_WEBHOOK_SECRET` for `payment.captured`, `payment.failed`, and `refund.processed`.
- **Cancellation Refunds:** Cancelling a paid Razorpay booking via `PATCH /api/bookings/:id/cancel` automatically initiates a Razorpay refund via `razorpay.refundPayment()` and records `refundId` and audit logs.

---

## 11. Complete REST API Reference

All routes are mounted under `/api` in `server/src/routes/index.js` and validated with Zod schemas:

### Health & System
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/health` | Public | Server health, DB status (`up`/`down`), Redis status, Razorpay & SMS configuration status |

### Authentication
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/auth/signup` | Public | Register with name, email, password, optional phone & gender; sets `hm_token` cookie |
| `POST` | `/api/auth/login` | Public | Sign in via email/phone + password (`bcryptjs`) |
| `POST` | `/api/auth/request-otp` | Public (rate-limited) | Send 6-digit SMS/console OTP (`60s` cooldown, hourly IP/phone limits) |
| `POST` | `/api/auth/verify-otp` | Public (rate-limited) | Verify 6-digit OTP (5-attempt lockout) and issue JWT cookie + token |
| `GET` | `/api/auth/me` | Optional | Returns `{ user }` or `{ user: null }` |
| `POST` | `/api/auth/quick-role` | Dev only, opt-in | Demo login for the demo staff numbers when `ENABLE_QUICK_ROLE=true`; `403` otherwise and always in production |
| `POST` | `/api/auth/logout` | Public | Clears `hm_token` cookie and logs session logout |

### Public Places, Quotes & Tracking
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/places` | Public | Coimbatore hub, radius (`15 km`), and landmark coordinates |
| `POST` | `/api/quote` | Public | Authoritative quote breakdown, zone check & vehicle suggestion |
| `GET` | `/api/track/:bookingId` | Public | Sanitized tracking view (status, timeline, locker, vehicle, ETA — no customer/captain PII or OTP); includes offline fallback |
| `GET` | `/api/vehicles` | Public | Fleet summary with locker occupancy counts (supports offline fallback) |
| `GET` | `/api/vehicles/:id/lockers` | Public | Locker labels & statuses (`free`, `holding`, `out_for_delivery`) for vehicle code or ID |
| `POST` | `/api/partners` | Public (rate-limited) | Submit corporate/hotel/station partner enquiry |

### Customer Bookings, Uploads & Payments
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/bookings` | Customer/Any auth | Validate geofence & time window, reserve locker, compute quote, return booking + one-time 4-digit `handoverOtp` + WhatsApp URL |
| `GET` | `/api/bookings` | Customer/Any auth | List user bookings (includes assigned `vehicle.captain` details, photos & payment state) |
| `GET` | `/api/bookings/:id` | Customer/Any auth | Get single booking owned by user |
| `GET` | `/api/bookings/:id/whatsapp` | Public | Generate pre-filled WhatsApp tracking/delivery notification URL |
| `PATCH` | `/api/bookings/:id/cancel` | Customer/Any auth | Cancel booking (`booked` within cancel window), free locker & trigger Razorpay refund if paid |
| `POST` | `/api/upload` | Auth | Upload JSON base64 or raw image to Cloudinary or `server/uploads/` |
| `GET` | `/api/payments/config` | Public | Public Razorpay availability & `keyId` (never secrets) |
| `POST` | `/api/payments/create-order` | Auth | Create Razorpay or simulated order (alias: `/api/payments/razorpay/order`) |
| `POST` | `/api/payments/verify` | Auth | Verify checkout signature & mark paid (alias: `/api/payments/razorpay/verify`) |
| `POST` | `/api/payments/razorpay/webhook` | Razorpay HMAC | Raw-body webhook handler (`captured`, `failed`, `refund.processed`) |

### Captain & Vehicle Operations
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `GET` | `/api/captain/jobs` | `captain`, `admin` | Assigned vehicles & active/today IST jobs (prices stripped) |
| `POST` | `/api/captain/bookings/:id/photos` | `captain`, `admin` | Upload raw binary JPEG/PNG/WebP seal photo (`5 MB` max, magic-byte verified) |
| `PATCH` | `/api/captain/bookings/:id/status` | `captain`, `admin` | Advance status sequentially: `picked_up → in_locker → on_the_way → arrived` |
| `POST` | `/api/captain/bookings/:id/handover` | `captain`, `admin` | Rate-limited 4-digit OTP handover check (`5` max attempts) → `delivered` & frees locker |
| `POST` | `/api/vehicles/:id/location` | `captain` (own), `admin` | Record permanent `LocationPing`, update vehicle coordinates & broadcast live ETA |

### Client Webpage Telemetry
| Method | Path | Auth | Description |
| --- | --- | --- | --- |
| `POST` | `/api/telemetry/batch` | Optional (rate-limited) | Ingest up to 50 UI/navigation/error events via JSON or `text/plain` `sendBeacon` (`202 Accepted`) |

### Admin Operations & Intelligence (`role: 'admin'`)
| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/api/admin/stats` | Fleet, locker, booking status, user & booked value summary |
| `GET` | `/api/admin/bookings` | Filterable/paginated booking table (`status`, `date`, `from`, `to`, `search`, `page`, `limit`) |
| `GET` | `/api/admin/bookings/:id/full` | Complete booking payload + chronological audit log trail |
| `PATCH` | `/api/admin/bookings/:id/assign` | Reassign booking to another vehicle & free locker |
| `PATCH` | `/api/admin/bookings/:id/status` | Superior Admin status override (any valid status + note + optional auto-refund on `cancelled`) |
| `POST` | `/api/admin/bookings/:id/unlock-handover` | Reset locked OTP attempts (`handoverAttempts = 0`) and optionally regenerate & push new handover OTP |
| `POST` | `/api/admin/broadcast` | Send live real-time notice banner to `all`, `captains`, `customers`, `booking`, or `user` |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/vehicles`, `/:id` | Full vehicle & locker inventory management |
| `GET` / `POST` / `PATCH` / `DELETE` | `/api/admin/captains`, `/:id` | Captain onboarding, updates & safe removal |
| `GET` | `/api/admin/customers`, `/:id/logs` | User booking/spend directory & per-user full activity history |
| `GET` | `/api/admin/logs`, `/summary`, `/export` | Filterable audit log query, counts summary & full JSON/CSV export |
| `GET` / `PATCH` | `/api/admin/partners`, `/:id` | Partner enquiry review & workflow status updates |

---

## 12. Socket.IO Events & Rooms

- **Client → Server:**
  - `track:join` (`bookingId`, ack) — Join `booking:<id>` for public live GPS & status updates.
  - `track:leave` (`bookingId`) — Leave booking tracking room.
  - `portal:join` (`token?`, ack) — Authenticate and auto-join role/user/vehicle rooms (`user:<id>`, `captain:<id>`, `vehicle:<code>`, `role:customer`, `role:captain`, `admin:logs`, `admin:all`).
  - `admin:join` (`token?`, ack) — Join Admin real-time log & alert stream.
- **Server → Clients:**
  - `vehicle:location` — Live vehicle coordinates, speed, heading, and ETA for a tracked booking.
  - `booking:status`, `booking:assigned` — Customer tracking updates.
  - `sync:update` & typed events: `sync:booking_created`, `sync:booking_status`, `sync:booking_assigned`, `sync:booking_cancelled`, `sync:payment`, `sync:photo_uploaded`, `sync:handover_unlocked`, `sync:vehicle_location`.
  - `admin:alert` — Live notifications into Admin Operations bell drawer.
  - `admin:notice` — Operations broadcasts & regenerated handover OTP notices.
  - `audit:log` — Real-time stream of every new `AuditLog` entry to connected Admin sessions.

---

## 13. Data Models & Offline Fallbacks

Located in `server/src/models/`:
- `User.js` — `name`, `email`, `phone`, `password` (bcrypt), `gender`, `role` (`customer`/`captain`/`admin`), `lastLoginAt`, `lastSeenAt`, `loginCount`
- `Otp.js` — Hashed SMS login OTPs with 5-minute TTL
- `Vehicle.js` — `code`, `type`, `lockerCount`, `captain`, `status`, GeoJSON `currentLocation`, `speed`, `heading`, `lastSeenAt`
- `Locker.js` — `vehicle`, `label`, `status` (`free`, `holding`, `out_for_delivery`), `booking`
- `Booking.js` — `bookingId`, `user`, `serviceType`, GeoJSON + labeled `pickup`/`drop`, `pickupTime`, `holdHours`, `bags`, `weightKg`, `distanceKm`, `price`, `vehicle`, `locker`, `sealNumber`, `photos`, `otpHash`, `handoverAttempts`, `status`, `statusHistory`, `payment` (`status`, `provider`, `method`, `ref`, `orderId`, `refundId`, `paidAt`, `refundedAt`)
- `LocationPing.js` — Permanent vehicle GPS breadcrumb history
- `AuditLog.js` — Immutable industry-standard audit & telemetry ledger
- `PartnerEnquiry.js` — Corporate/hotel partnership submissions
- `memStore.js` — Automatic in-memory users, bookings & audit buffer fallback whenever `mongoose.connection.readyState !== 1` (combined with disk NDJSON in `server/logs/audit-events.ndjson`).

---

## 14. Security & Compliance

- **Helmet Content Security Policy (`server/src/index.js`):** Strict allowlist for fonts, Leaflet/unpkg, OSM tiles, Checkout Razorpay; **`script-src-attr: 'none'`** blocks all inline `onclick=` attributes.
- **Input Validation:** Every route runs Zod `.strict()` or explicit schema validation (`server/src/middleware/validate.js`), rejecting unknown parameters cleanly.
- **Passwords & OTPs:** Hashed via `bcryptjs`; handover OTPs shown once at booking creation (kept client-side only in `sessionStorage` until logout).
- **Rate Limiting (`server/src/middleware/rateLimit.js`):** Protects OTP requests, OTP verification, handover OTP attempts (plus 5-attempt database lockout), partner enquiries, and client telemetry bursts.
- **Static Isolation:** Express explicitly serves public web assets only — `server/`, `.env`, logs, and internal source files are never exposed.

---

## 15. Project Directory Structure

```text
Holdmate v1/
├── index.html                   # Public landing page, quote, locker bay, quick track, booking modal
├── login.html                   # Standalone Sign In / Create Account portal
├── dashboard.html               # Customer Member Portal (Bookings, Book Tab, GPS Radar, Safety, QR Pass)
├── captain.html                 # Captain Mobile Dispatch, Seal Photos, GPS Ping & OTP Handover
├── admin.html                   # Admin Operations (KPIs, Overrides, Broadcasts, Fleet, Users, Audit Logs)
├── legal.html                   # Terms, Privacy, Refunds, Luggage Protection & Prohibited Items
├── contact.html                 # Customer Care & Contact hub (+91 93619 85853, Coimbatore HQ)
├── robots.txt                   # Search engine crawl rules
├── sitemap.xml                  # Sitemap for public URLs
├── .gitignore                   # Excludes .env, node_modules, server/uploads/, server/logs/
├── css/
│   └── style.css                # Unified Black/Mint & White/Emerald design tokens + responsive UI
├── js/
│   ├── theme.js                 # Zero-FOUC Dark/White theme manager
│   ├── api.js                   # Fetch wrapper, sessionStorage OTP helper, auth state, HM.confirm() modal
│   ├── auth.js                  # Login/Signup & role-aware redirects
│   ├── main.js                  # rAF ticker, animations, service drawer, live locker sync, Quick Track
│   ├── booking.js               # Places, quotes, 3-step booking flow
│   ├── gps.js                   # Lazy Leaflet radar map, OSRM routes, Socket.IO tracking
│   ├── dashboard.js             # Member portal tabs, bookings cards, Razorpay flow, Handover QR modal
│   ├── captain.js               # Captain jobs, status pipeline, photo uploads, GPS broadcaster, OTP handover
│   ├── admin.js                 # Admin tables, real-time alerts, status override, broadcasts, audit explorer
│   ├── qr.js                    # Pure-JS ISO/IEC 18004 QR SVG encoder
│   └── telemetry.js             # Client webpage telemetry & error collector -> /api/telemetry/batch
└── server/
    ├── package.json             # Express, Mongoose, Socket.IO, Zod, Helmet, bcryptjs, dotenv
    ├── README.md                # Backend-specific operational guide
    ├── requests.http            # VS Code REST Client collection
    ├── scripts/
    │   ├── make-admin.js        # CLI to create/promote an admin (`npm run make-admin`)
    │   └── lint.js              # Node syntax & debugger guard
    ├── test/
    │   ├── api.test.js          # Core pricing, auth, bookings & admin guard tests
    │   ├── audit.test.js        # AuditLog immutability, sanitizer, telemetry, CSV/JSON & sync tests
    │   ├── features.test.js     # QR SVG, image magic-bytes upload, partner enquiries
    │   ├── integration_launch.test.js # Production launch env, Resend email, warnings & make-admin tests
    │   ├── ops.test.js          # Captain transitions, OTP handover, GPS ping broadcasts
    │   ├── razorpay.test.js     # Razorpay signatures, config, order/verify & refund tests
    │   ├── section3.test.js     # ID generation, time-window locker overlap, unlock handover
    │   └── ux_improvements.test.js # Customer/Public captain PII boundary & offline fallbacks
    └── src/
        ├── index.js             # Express app, CSP, Socket.IO bootstrap, 404 & error handling
        ├── seed.js              # Seed data + non-destructive demo bootstrap
        ├── config/              # env.js, db.js, pricing.js, places.js, warnings.js
        ├── models/              # User, Otp, Vehicle, Locker, Booking, LocationPing, AuditLog, PartnerEnquiry, memStore
        ├── middleware/          # auth.js, validate.js, rateLimit.js, auditRequest.js, error.js
        ├── routes/              # index.js (complete REST API router)
        ├── controllers/         # auth, public, bookings, vehicles, captain, admin, upload, payment, partners, telemetry
        ├── services/            # audit, booking, email, notification, pricing, razorpay, realtime, redis, upload, sms/
        └── utils/               # AppError, asyncHandler, geo, ids, schemas, time
```

---

## 16. Verification & Test Coverage

All automated checks and live end-to-end flows passed after the final code edit:

- **Syntax & Lint (`npm run lint`):** `checked 79 JS files: all clean.`
- **Unit & Integration Test Suite (`npm test`):** **36 / 36 passed** (`0 failed`, `0 skipped`) across 8 test suites (`api.test.js`, `audit.test.js`, `features.test.js`, `integration_launch.test.js`, `ops.test.js`, `razorpay.test.js`, `section3.test.js`, `ux_improvements.test.js`).
- **CSP Inline Event Audit:** Verified zero `on*= ` inline HTML/JS handlers across all `.html` and `js/*.js` files.
- **Live Server & Endpoint Verification (`http://localhost:5000`):**
  - All 7 HTML routes (`/`, `/login.html`, `/dashboard.html`, `/captain.html`, `/admin.html`, `/legal.html`, `/contact.html`) + updated client bundles served HTTP `200`; unmatched browser routes returned HTTP `404`.
  - Full live 3-portal E2E flow passed (`201` customer booking → `200` simulated Razorpay order & verify `paid` → `200` captain pickup → `200` admin status override `arrived` → `200` captain OTP handover `delivered` → `200` admin broadcast → `202` telemetry ingest → `200` admin CSV log export).

---

## 17. Remaining Production / External Setup

These items depend on external accounts/credentials or final browser inspection before public deployment:

1. **MongoDB Atlas Credentials (`server/.env`):** Update `MONGODB_URI` credentials and Atlas Network Access IP whitelist (when offline, the local server automatically uses `memStore` + `server/logs/audit-events.ndjson`).
2. **Production Credentials (`server/.env`):**
   - Configure real `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, and `RAZORPAY_WEBHOOK_SECRET` for live UPI/Card payments.
   - Configure `SMS_PROVIDER` (`messagecentral`, `msg91`, or `fast2sms`) for live SMS OTPs (and complete TRAI DLT setup if using MSG91).
   - Optionally add `CLOUDINARY_*` for persistent cloud photo hosting, `RESEND_API_KEY` + `EMAIL_FROM` + `ADMIN_ALERT_EMAIL` for email alerts, and `REDIS_URL` for multi-instance deployment.
   - Set `NODE_ENV=production`, `PUBLIC_BASE_URL`, and `CORS_ORIGINS` to your production HTTPS domain.
3. **Interactive Visual QA & Social URLs:** Open `http://localhost:5000` in Chrome to walk through the UI visually across desktop/mobile and Dark/Light themes, and replace placeholder `#` social handles in `index.html` with live Instagram/LinkedIn/X/YouTube URLs when ready.
4. **Published Branches (`upstream`):** Integrated on `full-collaboration` and finalized on `unified-final`.

---

## Credits

Map tiles & data © OpenStreetMap contributors. Road routing by OSRM. Geocoding by Nominatim.  
© 2026 HoldMate Logistics Technologies, Coimbatore, Tamil Nadu. Lock Smart, Travel Light.
