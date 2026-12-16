# BasicDelivery

A stripped-down delivery store: a menu, a cart, sign-in by phone number, and the owner's dashboard. It's built from two earlier apps:

- **Pure Nectar Delivery** (`PureNectarDelivery`): the setup (static pages, one Netlify Function for the API, PostgreSQL on Supabase), the owner and customer sides, orders that hold stock, delivery windows (`public/assets/schedule.js`, copied as-is) and Ask the budtender, with its hard cost limits.
- **WhiteLabel**: the menu list (a small photo, the name and price, how much is left, the description behind a **Description** button) and the photo viewer you can swipe through (`public/assets/photo.js`).

Left out on purpose: medical cards and ID photos, patient approval, trip tickets and Form 004, records and PDFs, Build Your Ounce and the pricing tiers, zones and the route map, the AI description writer, search-engine pages and listings, the store-look switch, test patients, and email. See `docs/SPEC.md` for what's in and why.

## What it does

**Customers** (`/`, `/cart/`, `/account/`, `/ask/`)
- **Menu:** the banner logo (or the business name), the phone number, category tabs, and each product with its photo, price ("From $35" when there's more than one), how much is left and **Description**. **Add** adds a single-price product; for several prices it opens them (1/8 oz $35, 1/4 oz $60…), each with its own Add. Tap a photo to see it big and **swipe to the next product**: the prices and Add buttons are under the photo too, so people can shop by swiping.
- **Cart and checkout:** change amounts, the delivery fee and minimum, then sign in (if they haven't) and give a name and address. With delivery windows on, they pick a window. Payment is whatever Settings says ("Cash on delivery").
- **Signing in and signing up are the same steps:** a mobile number, then a 6-digit code by **text message** or **Telegram**. New accounts are asked their name. No passwords. People stay signed in for 90 days, renewed on every visit.
- **Account:** their orders (cancel until it's on the way), name and address, Telegram for order updates, sign out.
- **Ask the budtender** (when it's on): a short chat about what's in stock, for any signed-in customer.
- **Age check** (Settings: on or off, 18 or 21; on at 21 to start): asked once per phone.

**The owner and drivers** (`/app/`, signing in with the same phone-and-code steps)
- **Orders:** open orders (by window when windows are on), each with Call, Text, the address as a Google Maps link, the items and note, and **Start delivery**, **Delivered** and **Cancel** (with a reason). The list refreshes by itself. **Download all orders (CSV)**.
- **Products** (owner): name, category, description, one photo, the stock unit (g, oz, each…), up to 8 prices (each says how much stock it uses: an eighth uses 3.5 g), stock (add, or set a count) with a history, show or hide, and the menu order (▲ ▼).
- **Customers** (owner): everyone who's signed up, what they've ordered, and whether they use Telegram.
- **Settings** (owner): Business (name and phone), **Banner logo** (upload; it keeps its own shape), Delivery (ZIP codes, minimum, fee, how people pay), **Delivery windows (on/off)**: the days you deliver, when the first window starts each day, the **number of windows** and the **hours per window** (back to back: 4 windows of 2 hours from 10 AM is 10–12, 12–2, 2–4, 4–6), orders per window, days ahead, the same-day cutoff, prep time and closed dates. Also **Ask the budtender (on/off)** with daily limits and notes, Age check (on/off, 18 or 21), the sign-in code status, and New orders on Telegram.
- **Drivers** (`DRIVER_PHONES`) see Orders only.

**Stock:** placing an order holds what it uses (available → held, rows locked so two people can't buy the last of something); delivering moves it to sold; cancelling puts it back.

**Telegram messages** go to customers who signed in with Telegram (order in, on the way, delivered, cancelled by the store) and to the owner and drivers who did (every new order, customer cancellations). Nothing about orders is ever sent by text message.

## Going live

1. **Supabase:** create a new project (East US, Ohio, next to Netlify's server). In **SQL Editor**, paste all of `db/schema.sql` and run it. **Connect → Transaction pooler** (Shared pooler, port 6543) gives the `DATABASE_URL`; put your database password in it.
2. **Netlify:** **Add new site → Import an existing project → GitHub →** `BasicDelivery`. `netlify.toml` sets everything. Under **Site configuration → Environment variables** add:

| Variable | Value |
|---|---|
| `DATABASE_URL` | the Supabase transaction-pooler string |
| `OWNER_PHONES` | the owner's mobile number (comma-separated if more than one), any format |
| `DRIVER_PHONES` | optional: drivers' numbers |
| `APP_URL` | optional until the domain is final, e.g. `https://basicdelivery.netlify.app` |
| `TELEGRAM_BOT_TOKEN` | for codes and messages by Telegram (below) |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM` | for codes by text message (below). `TWILIO_FROM` is the sending number (+1…) or a Messaging Service SID (MG…) |
| `ANTHROPIC_API_KEY` | for Ask the budtender (Claude Console → API keys; set a monthly spend limit there too) |

3. Deploy, open `https://<your site>/app/` and sign in with the `OWNER_PHONES` number.
   - **Before Telegram or Twilio is set up ("setup mode")**, codes aren't sent: find yours in Netlify → **Logs → Functions → api** (look for `[code]`). Set up at least one before sharing the store, since customers can't see the log.
4. In the dashboard: **Settings** (business name and phone, banner, delivery), then **Products → Add a product**. New products start hidden: open one, add a photo, and tap **Show on the menu**.
5. Something says "Something went wrong"? Open `https://<your site>/api/health`: it says in plain words what's set up and what to fix.

### Telegram (free)

1. In Telegram, message **@BotFather**, send `/newbot`, and pick a name and a username (it must end in `bot`).
2. Copy the token it gives you into `TELEGRAM_BOT_TOKEN` in Netlify and redeploy.
3. That's all: the app connects the bot to the site the first time someone picks Telegram. **Settings → Sign-in codes → Reconnect the Telegram bot** does it again if the site's address changes.

How a first Telegram sign-in works: the site shows **Open Telegram**; the person taps **Start**, then **Share my phone number**. Telegram vouches for the number, and only if it's the number they typed does the bot send the code. After that, codes go straight to their Telegram chat.

To get new orders on Telegram yourself: **Settings → New orders on Telegram → Connect Telegram** (or sign in with Telegram once).

### Text messages (Twilio)

Texting turns on by itself once all three Twilio variables are set in Netlify and the site is redeployed: the sign-in screen then shows **Text me a code** next to Telegram. Before that:

1. Make a Twilio account and buy a US phone number in it.
2. Register that number for **A2P 10DLC** in the Twilio Console (a business profile, then a "brand", then a "campaign" for sign-in codes). US carriers block unregistered app texts.
3. Copy the **Account SID** and **Auth Token** (Console home page) into `TWILIO_ACCOUNT_SID` and `TWILIO_AUTH_TOKEN`, and the number (+1…) or a Messaging Service SID (MG…) into `TWILIO_FROM`. Redeploy.
4. Check **Settings → Sign-in codes**: Text messages should say On.

Codes are texted to US and Canada numbers only (`SMS_ANY_COUNTRY=true` allows others; it's off so bots can't run up the bill texting expensive foreign numbers). Each code costs a cent or so.

**Read this before relying on texts.** Twilio, Telnyx and the US carriers don't allow cannabis businesses on any kind of number, even when the messages never mention cannabis (Pure Nectar Delivery's spec, section 10, Nov 27, 2026). An account can be shut off without warning. Telegram doesn't have that problem, which is why it's here. If texts are refused, the sign-in screen says so and offers Telegram.

## Every update after that

- Each push to `main` deploys the live site.
- **If a change touches `db/schema.sql`, run all of it in Supabase → SQL Editor first.** It only adds what's missing and never deletes anything.

## Running it locally

```bash
npm install
createdb bd && psql bd -f db/schema.sql
DATABASE_URL=postgres://localhost/bd OWNER_PHONES=2075550100 npm run dev
# open http://localhost:8888 (codes are printed in this terminal: setup mode)
DATABASE_URL=postgres://localhost/bd node tests/seed.mjs   # optional: a sample store
```

### Tests

```bash
npm test                     # phone numbers, the cart's rules, delivery windows (no database)
createdb bd_test && psql bd_test -f db/schema.sql
DATABASE_URL=postgres://localhost/bd_test npm run test:api
```

The API test wipes every table in that database, then starts stand-ins for Telegram, Twilio and Claude (port 8897) and the dev server (port 8891). It goes through text and Telegram sign-in (including someone else's contact card and the wrong number), rate limits, settings, products and photos, the banner, orders (prices, ZIP codes, the minimum, stock, double taps), start, delivered and cancel with stock moving, delivery windows filling up, Ask the budtender's limits, the customer list and the orders file.

## Files

- `public/index.html` + `assets/menu.js`: the menu. `assets/photo.js`: the big photo and swiping (from WhiteLabel). `assets/cart.js`, `account.js`, `ask.js`: the other customer pages. `assets/shop.js`: header, tab bar, cart storage, age check. `assets/signin.js`: the phone-and-code steps (every page uses it).
- `public/app/`: the dashboard. `assets/image.js`: shrinking photos and the banner on the phone before upload.
- `assets/rules.js`: the cart's rules (totals, stock across options), shared by the browser and the server. `assets/schedule.js`: delivery windows (from Pure Nectar Delivery).
- `assets/base.css`: the colors and type (Bricolage Grotesque, self-hosted, SIL Open Font License); `store.css`, `app/app.css`.
- `src/server/app.js`: every `/api/*` route. `auth.js`: codes, sessions, rate limits and the Telegram bot's sign-in steps. `telegram.js`, `sms.js`, `notify.js`, `settings.js`, `products.js`, `orders.js`, `budtender.js`, `health.js`.
- `db/schema.sql`: the tables. `netlify/functions/`: the API and a daily tidy-up.
