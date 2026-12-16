# BasicDelivery: Spec

Version 0.2 · December 16, 2026 · Step 1 built and live; step 2 changes

Repo: `harmoniclinguistics-maker/BasicDelivery` · Hosting: Netlify · Database: Supabase (PostgreSQL)

## 1. What this is

A smaller version of Pure Nectar Delivery, stripped to the essentials: an owner side and a customer side, a menu, a cart, delivery, and sign-in by phone number. Nothing about medical cards or ID. The business's name, phone and banner logo come from Settings, so the app isn't tied to one brand.

## 2. Decisions (December 14, 2026, the user's)

1. **No medical card or ID** anywhere: no documents, no approval, no patient statuses. Anyone who verifies a phone number can order.
2. **Settings removed:** search engine listing, store look (Frosted Dawn), test patients. **Trip tickets removed.**
3. **Business settings are a name and a phone number.**
4. **Sign-up by phone number,** verified with a **6-digit code by text message or Telegram.**
5. **Delivery windows are optional** (a switch in Settings).
6. **Ask the budtender is optional** (a switch) and open to any signed-in customer.
7. **A banner-style logo** can be uploaded.
8. **The menu list and photo swiping come from WhiteLabel,** with **several prices per product**, shown when the photo is opened too.

## 3. Choices made while building (step 1), open to change

- **No passwords.** The phone-and-code steps both sign up and sign in. Sessions last 90 days, renewed on every visit.
- **Owner and drivers by phone number** (`OWNER_PHONES`, `DRIVER_PHONES`), signing in the same way. Drivers see Orders only.
- **Telegram uses the business's own bot** (free, from @BotFather), not Telegram's paid Gateway service, because the bot can also send order updates. A first Telegram sign-in asks the person to share their number with the bot; the code is sent only if Telegram's number matches the one typed.
- **Texts are for sign-in codes only,** through Twilio, US and Canada numbers only. Order updates go by Telegram. (Carriers and Twilio refuse cannabis businesses: see the README.)
- **No email at all** (accounts have no email address). The owner hears about new orders on Telegram and on the Orders tab, which refreshes itself.
- **Setup mode:** with neither texts nor Telegram set up, codes are printed in the Netlify function log, so the owner can sign in before anything else is ready.
- **Prices:** each product has a stock unit (g, oz, lb, ml, pack, each) and up to 8 price options. Each option says how much stock it uses ("1/8 oz", $35, uses 3.5 g), so one stock count serves every size. This replaces Build Your Ounce, tiers and Max Pack.
- **One photo per product** (the WhiteLabel menu has one per line), square, shrunk on the phone with a small copy for the list.
- **Delivery area** is a list of ZIP codes (empty: anywhere), one order minimum and one delivery fee, in place of zones and the map.
- **Payment** is a line in Settings ("Cash on delivery"); nothing is charged online.
- **Age check:** on or off, and 18 or 21 (the user's choice, Dec 16). On at 21 to start. No order limits for now (Dec 16).
- **Delivery windows** are set by the owner (Dec 16): the days delivered, when the first window starts each day, the number of windows a day (1 to 12) and the hours per window (30 minutes to 8 hours), back to back. Pure Nectar's 10 AM to 6 PM in four 2-hour blocks is just the starting setting. Orders per window, days ahead, the same-day cutoff, prep time and closed dates stay. Eastern time. Off: customers just place the order ("We'll contact you about the delivery time").
- **Customers cancel** their own order until it's on the way.
- **Ask the budtender** keeps the hard limits: 300-character questions, 300-token answers, 3 turns of history, Claude Haiku, no web search, a daily limit per customer (20) and for the store (300). The instructions are generic (business name, menu, no medical advice); the owner adds notes in Settings.
- **Look:** quiet chrome so the owner's banner carries the identity: cool off-white page, deep ink text, one cobalt accent for anything you tap to buy or act, Bricolage Grotesque for names, headings and prices, and the phone's own font for the rest. The photo viewer is dark so the product photos stand out.

## 4. What's built

See the README: the menu, cart and checkout, account, Ask, the dashboard (Orders, Products, Customers, Settings), Telegram and text sign-in, Telegram order messages, the CSV of all orders, `/api/health`.

## 5. Not built (from Pure Nectar Delivery), can come back

- The AI description writer for products.
- Phone orders entered by the owner, changing an order's items, moving an order to another window.
- The Today route map and stop order.
- Zones with their own minimums, fees and delivery days.
- Phone (web push) notifications.
- Monthly sales files and PDFs.

## 6. Answered (Dec 16, 2026)

1. Likely a cannabis business. Age check stays as a setting (on/off, 18 or 21); no order limits for now.
2. Text messages stay an option (they turn on when the Twilio variables are set).
3. Delivery windows are configurable (number of windows and hours per window).
4. Telegram is set up on the live site; Telegram sign-in works.

## 7. Still open

1. The business's time zone (windows assume Eastern time).
