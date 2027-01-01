# DIC Wealth

## Version 5.6: the staff dashboard, spreadsheets, the acquirer share

**Staff see one page: the CRM dashboard.** Everyone except the admin login gets the same page as the firm's Apps Script CRM
(`server/panel.html`, that page unchanged) working on this database (`server/panel.js`): Clients, Productivity, Leads, Activity,
Attendance, My KRA, Campaigns. A director also has Approvals, Employees and Task Centre for the whole firm, a team head for the
team. All other screens and their data addresses are closed to staff. The admin can look at any person's dashboard (People >
Logins > See dashboard, read only). Settings > Rules > What staff see: `portal` gives staff their modules back.

**After updating, load the CRM sheet once** (`npm run sync:sheet -- "/path/to/appscript CRM.xlsx" --apply`): it adds the due times,
follow-up status and task history that earlier versions did not keep. Nothing is duplicated.

**Acquirer share.** Motilal Oswal: `rate / 0.7 x (gross - broker sharing)`. Bahubali: the Share column of the brokerage file.
Each rate counts from its From date. "Acquisition % (distribution)" is stored but no calculation uses it.

**Employee advisory / Employee acquisition** is an option on Clients, Accounts, Sales and Client profitability, and a screen of its
own (Incentives). Advisory: the person is the RM and someone else is the acquirer. Acquisition: the person is the acquirer, whoever
advises; sales of every status are included.

**Target setting** (KRA): multiples of the salary for every role, role and salary per person, for one or many months at once.
Achievement is always of the same month.

**Spreadsheets.** Every list that can be edited opens as a sheet (`ui/Sheet.jsx`): type, paste from Excel, fill down, undo; it saves by itself.

**Sign-in limits (5.6.1).** Only wrong passwords count: 8 for one login and 120 for one internet address in 15 minutes. An
office shares one address, so before this, 60 sign-ins in 15 minutes locked everyone out, right passwords included. Behind
Render and Cloudflare the server now also sees each person's own address instead of the host's proxy. A restart clears the counts.

**Memory (5.6.2).** The server keeps the data in memory and now fits a 512 MB host with room to spare: with 66,000 records about
110 MB at rest and 125 MB while the daily jobs run (before: 150 and 230, and it stopped at its limit of 256). When changing code that
reads many records, copy a record with `{ ...r }` and leave a key out with `const { key, ...rest } = r`; never `delete` a key from
the copies, that takes eight times the memory. If the server goes down while an automatic job runs, the job gets one more try and is
then left for its next day, and the admin is told. `SCHEDULER=off` in the host's settings stops all automatic jobs.

One platform for a mutual fund distribution and broking business: clients across both brokers and mutual funds as one record, engagement, service desk, operations, incentives, HR, field tracking, the team's relationship centre, finance, goal planning, and a client app.

Built with Next.js (plain JavaScript and JSX only, no TypeScript), Express and MongoDB. One Node process serves the app, the API and the scheduler.

## Run it

You need Node.js 20.19 or newer and a MongoDB connection string (MongoDB 4.4 or later; any current Atlas cluster is fine).

```bash
npm install
```

Open `.env` and paste your MongoDB connection string at `MONGODB_URI`. Put the database name in it, for example `...mongodb.net/dicwealth?retryWrites=true&w=majority`. On MongoDB Atlas, also allow your IP address under Network Access.

```bash
npm run check     # proves the data layer works on your database; nothing of yours is changed
npm run seed      # loads the firm's original data (about a minute on a cloud database)
npm run build
npm start         # http://localhost:3000
```

For development use `npm run dev` in place of the last two lines.

Sign in with the admin login set in `.env` (`ADMIN_EMAIL` and `ADMIN_PASSWORD`). There is exactly one admin. It is created the first time the server or the seed runs; changing the password in `.env` later does not change an existing login (use the avatar menu, My account).

Without `MONGODB_URI` the app runs on a file store in `.data/`. That is fine for a first look; use MongoDB for real work.

## What the seed loads

`npm run seed` reads the three files in `seed-data/` exactly as they are:

| File | What comes from it |
| --- | --- |
| `appscript_CRM.xlsx` | Clients of Motilal Oswal, Bahubali and mutual funds, the team roster, sale declarations, notes and tasks, leads, onboarding cases, campaigns and their members, attendance, product rules, targets, appraisal history |
| `incentive_engine.xlsx` | Slab table, personal rates, October brokerage of both brokers, client profitability |
| `software.json` | Masters and totals read from WealthElite and DIC Wealth: sub-broker AUM, branches, monthly MIS, dashboard totals (kept for reconciliation) |

Nothing is stored twice:

- The same person in the workbook and in either software is one client. Accounts are matched by PAN, then mobile with name, then email with name. 12,416 accounts become 11,267 people in 1,056 families. Near matches wait in Data > Match review for a person to decide.
- Older copies and derived tabs inside the workbooks are skipped.
- Client rows from the two software are not loaded again, because the mutual fund sheet already carries them. Their totals are kept so Data > Reconcile can compare.
- Running the seed again changes nothing. `npm run seed -- --fresh` wipes the database first.

The roster's token and link columns are never stored.

`seed-data/` holds real client data. It is in `.gitignore`. Keep it out of any public place.

## A newer download of the Google Sheet

The team still fills the CRM Google Sheet. To bring what is new into the platform, download the sheet as Excel and run:

```bash
npm run sync:sheet -- "/path/to/appscript CRM.xlsx"           # shows what would change; writes nothing
npm run sync:sheet -- "/path/to/appscript CRM.xlsx" --apply   # loads it
```

(Data > Uploader does the same in the app.) Nothing is added twice: every row is found again by its key (client code,
sale id, lead id, note entry id, campaign and client, person and day). New rows are added; rows already here take what
changed in the sheet since the last load (a campaign outcome, a task marked done, a late check-out, an approval); a
field changed in the app since then keeps the app's value and is listed as a conflict. People are matched again only
when a client account changed. `--apply` first saves the collections it can touch to
`.data/backups/before-sheet-sync-<time>.json.gz`, and the load can be undone in Data > Loads. Running it twice changes
nothing the second time.

## People and logins

- **Employees**: People > Employees. New, open, edit and delete are on that screen (delete is for the admin; a person with mapped clients goes through the leaver protocol first, or the admin confirms).
- **One sign-in page for everyone**: the login ID is the person's email, or the employee ID (for example `fc34`) when there is no email; the employee ID works for everyone. A login is made with a temporary password, and the person must choose their own (8 or more characters, letters and a number) before anything else opens.
- **People > Logins** (admin): everyone on the roster with their login ID, view and status. "Give logins to the people without one" makes them all at once and downloads one PDF: a list, then a slip per person to cut and hand over. It is the only copy of the temporary passwords (only scrypt hashes are stored). Per person: New password, Change the view, Switch login off. `npm run logins` does the same from the Terminal (`--apply --out file.pdf`; `--everyone` renews all; `--url https://…` prints that sign-in address).
- **Views**: Director (a team head over the whole firm: every client, person and report; set only by the admin on the login), team head (their team), relationship manager (own clients), reactivation desk, associate (sub-broker: own clients), operations, support, accounts, HR. Each sees only its modules and its own clients. In the CRM sheet's roster, Admin = yes becomes Director, sub-brokers Associate, the reactivation desks Reactivation desk, and everyone else Relationship manager. Mobile, email and PAN are masked for everyone; a reveal needs a reason and is logged.
- **Passkeys**: anyone can add a fingerprint, face or screen-lock sign-in from My account. It needs https (or localhost).
- **Client app**: `/portal`. A client signs in with a login ID (`DW` and six digits) and a password made by the firm: on the client's record (Client app card: Make an app login, New password, Switch off) or for many clients at once in Clients > Client app logins. Each comes with a welcome letter (PDF, one page per client) and a message to send; the client chooses their own password the first time. Switching a login off or renewing its password ends the client's sessions at once. Sign-in with the registered mobile or PAN and a one-time code also works once WhatsApp or email keys are set. On a trial server (not production) the code is shown on the screen; a live server never does that, because anyone who knows a client's mobile number could then sign in (`PORTAL_DEMO_OTP=on` forces it, for a demo only).
- **Lead form**: `/join/walkin` for the reception, `/join/<employee code>` for a person's own link. QR codes for both are under Clients > Overview > Lead doors.

## Tests

```bash
npm test               # all of the below, on a copy of the file store
npm run test:engine    # the incentive engine on the firm's own October figures (28 checks)
npm run test:api       # every screen and action through the API (369 checks)
npm run test:feed      # registrar and broker files on a practice feed, and everything that waits for them (66 checks)
npm run test:connect   # each outside connector against a local stand-in, every document reader, face check, speech, the scenery, news, prices, orders, the hierarchy, go-live progress (97 checks)
npm run test:panel     # the staff dashboard, sheets, filters and targets
npm run test:security  # an attack on the running server: sessions, other people's records, injection, uploads, the phone key (52 checks)
npm run test:mongo     # engine and API checks on your MongoDB, in a scratch database "<name>_selftest" dropped at the end
python3 scripts/test-helper.py   # the browser helper in a real Chromium against a practice portal (needs Python Playwright)
```

The tests never run on your real data. `npm run test:mongo` takes about ten minutes on a cloud database.

`npm run sample:feed` writes a practice registrar feed (CAMS and KFintech layouts) for real clients on your list, with
made-up amounts, to `samples/feed/` (git-ignored: the files carry real names, so keep them private). Load it on a trial
copy to see the feed screens working, or undo each load after.

## Where things are

```
app/                 Next.js entry: layout, styles, one catch-all page
ui/                  The interface (JSX): shell, widgets, record screens, client 360, centre, planner, client app
ui/scene/            The live scenery: sky, weather, the market's day, the ticker (DayScene.jsx, WeatherBadge.jsx)
shared/              Used by both sides: schema of every record, roles, rules, calculators, the blueprint coverage list
server/              API, sign-in, database layer (with field encryption and the load journal), client app API, passkeys, browser helper API
server/engines/      Identity, importers, registrar feeds, file intake (mailbox, downloads, PDF text, OCR), document readers,
                     providers (SMS, voice, WhatsApp, model), push, incentives, insight, AI, messaging, HR, vault, reports, automations
server/tools/        The screens and actions of each module, described as data
scripts/             seed, check, practice feed, tests
extension/           The browser helper (load it unpacked in Chrome or Edge); see extension/README.md
mobile/              The staff app for Android (records the route with the screen off, catches fake-location apps); see mobile/README.md
public/              App icons, the two app manifests, the service worker, the offline page
seed-data/           The firm's original files (not committed)
```

Every record type is described once in `shared/schema.js`. Its list, form, filters, export and permissions come from that description, so a new field is one line.

## Switching connectors on

Each outside service is a thin connector. Put its keys in `.env`, restart, and that part goes from demo to live. `.env.example` explains every key; Settings > Connections shows what is on and the webhook address to give each provider.

| Connector | Keys | Turns on |
| --- | --- | --- |
| Email | `SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` (any mailbox's SMTP) | Email as a channel, statements, payslips, codes for the client app |
| WhatsApp Cloud API | `WA_PHONE_NUMBER_ID`, `WA_ACCESS_TOKEN`, `WA_APP_SECRET`, `WA_VERIFY_TOKEN`, `WA_BUSINESS_ACCOUNT_ID` | Messages, templates submitted to Meta and their approval read back, the WhatsApp menu, the shared inbox |
| SMS | MSG91, Twilio or Exotel keys (or any HTTP gateway) | SMS, with each template's DLT id |
| Calls | Exotel or Twilio keys (or any HTTP gateway) | Calls through the firm's line (rings the employee, then the client), AI calls through the provider's voice agent, call results and recordings |
| The firm mailbox | `IMAP_HOST`, `IMAP_USER`, `IMAP_PASS` (or Data > Uploader) | Registrar and broker files that arrive by mail, loaded every 15 minutes |
| Language model | `GEMINI_API_KEY` | Better summaries, translation on phones, writing out recordings, reading scanned pages, a natural voice for lesson podcasts |
| Translator | `TRANSLATE_URL` (the firm's own LibreTranslate: free, one Docker command in `.env.example`) | Translation between Bengali, Hindi and English on phones without the model key |
| Account Aggregator | `AA_URL`, `AA_CLIENT_ID`, `AA_CLIENT_SECRET`, `AA_PRODUCT_ID` (Setu AA Gateway, or a partner with the same calls) | Live bank balances that clients approve, the cash-flow picture from them, warnings before SIP debits the balance cannot cover (Data > Bank links) |
| KYC, order rail, index feed | `KYC_API_URL`, `ORDER_RAIL_URL`, `INDEX_FEED_URL` | Nightly KYC check, placing confirmed orders, the market-fall trigger, the index on the scenery's ticker |
| Weather for the scenery | none (Open-Meteo, free for non-commercial use); `OPEN_METEO_API_KEY` for a paid plan | Live weather and India AQI on the home page, the client app and the sign-in pages |

Without any key, these already work on the server: reading PDFs (statements, CAS, brochures, Form 26AS), reading bill
photos (English), filling PDF forms, signing plans, notifications on phones, face matching at check-in, lesson podcasts
saved as audio (with eSpeak NG installed: it is in the Docker image; on a Mac `brew install espeak-ng ffmpeg`), and
translation on the device in desktop Chrome.

Adding a key does not start a flood. People can message clients at once, but what journeys and automations send to clients is only rehearsed until the admin presses "Switch automated outreach on" in Engage > Overview.

Library > Go-live progress lists all 325 features of the blueprint and whether each works on this installation today,
worked out live from the keys in `.env` and the files actually loaded: in the code alone 271 work, 25 wait for a
provider account, 25 for registrar and broker files, 3 for the Android app on a phone and 1 for an outside security
test. Each feature turns to "works" by itself once what it needs is in; the page lists what is left, the step that
switches on the most first, and `npm run check` prints the same count. The security self-check also runs every night
(automation X3) and includes `npm audit`.

## Speed, pictures, markets (version 5)

**Speed with MongoDB Atlas.** When `MONGODB_URI` is set, the server reads each collection from MongoDB once (a few
seconds at start; the Terminal prints "Data in memory: … records") and answers every screen from memory, writing each
change to MongoDB first and then to memory. A screen that needed 10 to 40 round trips to a cloud database now needs none:
with 60 ms per database call the average screen went from 425 ms to under 40 ms. Growing logs (audit trail, trail
points, load journal) and file bytes stay in MongoDB only. If another process writes to the same database (a seed, a
second server) this server notices within 5 seconds and reads those collections again. Run one server per database.
`MONGODB_CACHE=off` goes back to asking MongoDB for every read.

**Loading feedback.** A bar along the top of the window whenever anything loads; a spinner in any button while its action
runs; a skeleton instead of a blank page; when a filter or dropdown changes, the old results stay, dimmed, until the new
ones arrive; screens seen before open at once and refresh in the background.

**Hierarchy** (People > Hierarchy). The firm as a tree: zoom (buttons or Ctrl + wheel), pan, search, fold teams. Each
card shows the person's role, whether they are on duty, and their book (assets, clients, SIP a month), rolled up for
team heads. The admin, HR and team heads drag a card onto a manager to change who a person reports to (their team moves
with them); every move is confirmed, written to the audit trail and can be undone from the message. "Suggest from the
client book" places associates under the relationship manager who looks after most of the clients they brought in.
Team heads now see their whole team, every level down.

**Pictures.** The home page shows cards with trends, conversations per week, when conversations happen (a heat map),
clients by tier, sales per month, the leads funnel, today's rings, news and dates, scoped to the person (the firm, a
team, or one book). Every bar, line and donut on every screen is drawn by the new chart set, with hover read-outs.
Trend lines grow from a record written every evening at 23:30 (automation D12).

**Markets** (new menu item). Live market board (indices, watch list, gainers and losers, sectors), news from the RSS
feeds of the Economic Times, Mint, Moneycontrol and the RBI (headline, short summary, link to the publisher), the dates
coming up (market holidays, tax dates, the RBI's policy dates, the Union Budget, and the firm's own dates such as NFOs),
and the dealing desk: an order for a client, sent through Motilal Oswal only after recording how the client confirmed it.
Prices need a source: the Motilal Oswal OpenAPI (free to its users; set the `MOSL_` keys) or any JSON price feed
(`MARKET_FEED_URL`). Without one, the board says so and shows no prices.

**Wealth visualiser** (Goals > Wealth visualiser, and the client app's new Plan tab): SIP growth with a yearly step-up and
the cost of waiting, a goal planner (future cost, SIP needed, lump sum needed), an allocation builder with a likely,
good and poor range, and a monthly budget drawn as a money-flow picture against the 50/30/20 guide. The client app's home
also shows the client's money in a picture, what it could become in 10 years, the market, news and their own dates
(SIP debits, goals).

## Version 5.2: the menu, the assistant, autopilot and the pages

**Menu.** A sidebar on the left (sections Everyday, Business, Team, Control, each item with its icon, badges for unread
messages and for today's automatic runs), foldable to icons only; on a phone it slides in from the menu button. A bar
along the top shows where you are, a search field (or press `/`), sounds on or off, messages, alerts and light or dark.

**Ask AI** (the button at the bottom right, the button in the menu, or Ctrl J): a panel with a chat that answers from the
firm's data within the person's scope, with suggestions for the screen in use, the morning brief and "what needs me now".

**Autopilot** (AI > Autopilot): every automation as a card with an on/off switch (admin), "Run now" (admin, heads,
operations) and "See the flow": when it starts, what the platform does, the one moment a person decides, and the result.
With the jobs that ran today, the actions they took (counted from results such as "12 reminders sent") and an estimate
of the manual work saved at two minutes per action.

**Every list** opens with a picture: how many, added this week, money totals, the split by status and by person (hide it
with the cross). Empty lists explain themselves and offer to add the first record or load a file. The record panel has a
Done button and an Edit button at its foot.

**Feel.** Buttons press in; a soft tick on clicks, a chime when something is saved, a low tone for a problem, a pop when a
panel opens. The speaker button in the top bar turns sounds off (kept in that browser).

**Map tiles (5.2.2).** The app sends `Referrer-Policy: same-origin`, so record addresses never leave it. OpenStreetMap's
tile servers refuse requests that carry no page address and answer with an "Access blocked" picture, so the map tiles
alone use `referrerpolicy="strict-origin-when-cross-origin"`: they send only the site's address (for example
`https://app.example.com/`), never the page path. Keep that attribute if the map code changes, and keep the
"© OpenStreetMap contributors" credit, which links to openstreetmap.org/copyright. The Live map title now reads "Today: 3
people on the map" or "Today: no one on the map yet", with a line saying when people appear.

**Page width (5.2.3).** Inside the sidebar layout the page column is a flexbox, where `.wrap { margin: 0 auto }` made the
page box grow to fit its widest row (a long tab strip, a header with many buttons) up to 1360 px, so on laptop screens the
whole page slid sideways and the sidebar looked cut off. The page box now takes the column's width
(`.main > .wrap { width: 100% }`), the content column can never widen the page (`.main { overflow-x: clip }`), and tab
strips (`TabStrip` in `ui/kit.jsx`) scroll inside themselves, fade at an edge with more tabs, show an arrow to reach them
and slide the open tab into view. Checked on all 177 screens at 1470x735, 1280x720, 1024x768 and 412x880.

**Start anything (5.4).** The **+ New** button in the top bar (or the N key) opens what people start most: open an account
for a new client (the agent gives the name, mobile, PAN and platform; the client is recorded as a lead with the agent as
acquirer and the onboarding case starts with its steps), the sign-up link and QR for clients who register themselves
(`/join`, each welcomed and assigned), a new lead, a new task, mutual fund and share orders, charts, loading registrar and
broker files, and Go-live progress for the admin. The search (`/` or Ctrl K) lists the same actions first, filters them as
you type, and moves with the arrow keys and Enter. Markets > Charts embeds TradingView's free chart for any NSE or BSE
symbol (their data and branding).

## The live scenery

The staff home page, the client app's home and both sign-in pages open on a live riverside city with the firm's own
office on the near bank (the same idea as the HRMS scenery, drawn for a wealth business):

- The sun rises and sets at the real times for the office; the sky blends minute by minute; the moon, stars, city
  lights, riverside lamps and fireflies come out in the evening; boats, traffic on the bridge, birds and clouds move.
- The real weather (Open-Meteo, no key): clouds and a dimmer sun, rain with rings on the river, lightning in a storm,
  fog on the water, brown haze when the India AQI is poor; clouds and rain follow the real wind. A card shows the
  temperature, the AQI and a tip for client visits ("rain likely around 4 PM"); its panel has humidity, wind, rain
  chance, the AQI bar and "Use my location".
- Live business: one lit office window for each colleague on duty, the market's day (pre-open, open, closed, weekend,
  exchange holiday; hours and holidays in Settings > Rules: market), and a ticker with the book's own numbers (assets,
  SIP book, SIPs going out today, people on duty, the index if `INDEX_FEED_URL` is set). Clients see their own money
  and next SIP; sign-in pages show the market and the weather only. Festival lights and fireworks on the firm's
  festival days (Settings: festivals), and the flag on Republic Day and Independence Day.
- Previews in the address bar: `?sceneAt=18:40`, `?sceneWeather=rain` (clear, partly, cloudy, fog, drizzle, rain,
  heavy, storm, snow), `?sceneAqi=320`, `?sceneFest=fireworks`.

The weather is asked for the office (or, when the person has already allowed location, where they are, rounded to
about 5 km) and kept 10 minutes. If the server cannot reach Open-Meteo, the browser asks it directly. Open-Meteo's free
service is for non-commercial use: for the firm's live site, take its paid plan and set `OPEN_METEO_API_KEY`.

## Registrar and broker files

Data > Uploader reads the registrars' own mailback files (CAMS WBR2, WBR9, WBR22, WBR49; KFintech MFSD201, 203, 211,
243) and commission files, the broker's ledger-balance file, and the firm's own sheets. Excel, CSV and dBase, zipped or
not; locked zips open with the mailback password saved there. A file with columns it has not seen is mapped once and
known from then on. Every load is previewed first and can be undone exactly. Files can also arrive by themselves: from
the firm mailbox, from a download address on a schedule (Data > Sources), or from the browser helper.

From these files the platform works out scheme-level holdings (units, cost first in first out, value, XIRR, short and
long-term gains), SIP bounces, the SIP book, net sales, redemptions, assets moving away, idle money, laggards,
allocation drift, the tax window, trail expected against received folio by folio, and the client reports.

## On phones

Both apps install from the browser (Install app, or Add to Home Screen on an iPhone), open without a signal, and can
show notifications. Check-in takes a live selfie, matched on the server against the photo on the employee record
(People > Employees > the person > Add a photo); a mismatch goes to the head, or stops the check-in if Settings > Rules
says so (`hr.faceMatch`: review, block or off). In a browser, places are recorded while the app is open ("Keep screen
on" helps on the road).

For the field team there is also an Android app (`mobile/`): the same pages, plus the route recorded with the screen
off and fake-location apps reported to the head. It is built in Expo's cloud with one command; see `mobile/README.md`.
It has not been run on a phone yet.

## Browser helper

`extension/` is a Chrome and Edge extension. It signs in to vendor portals from the credential vault without showing the
password, fills the relayed OTP, and runs a portal's saved download steps, loading the report into the platform. See
`extension/README.md`.

## Deploy

`Dockerfile` runs the platform on any host. For data in India, pick an India region for the server and the database
(AWS Mumbai, Azure Pune, Google Mumbai or Delhi, DigitalOcean Bangalore; MongoDB Atlas in Mumbai) and record the regions
in Security > Where data lives. `render.yaml` describes one web service on Render (its nearest region is Singapore). On Render: New > Blueprint, pick the repository, then set `MONGODB_URI`, `APP_URL` and `ADMIN_PASSWORD`. Keep the server and the database in the same region. For any other host: `npm install && npm run build`, then `npm start` with the same variables.

`JWT_SECRET` signs the sign-in cookies. `ENCRYPTION_KEY` seals the credential vault: set it once and never change it, or stored passwords can no longer be opened.

## Things to know

- Scheme-level holdings, transactions and the SIP register were not in the files you gave, so those screens fill when the registrars' files are loaded. Client-level AUM and SIP totals are there now.
- PAN is stored encrypted field by field. A client can be found by the whole PAN, not by part of it.
- The incentive engine reproduces the workbook: October brokerage of both brokers to the rupee, every sale incentive row, and profitability for all 1,011 clients, except the advisor slab cost of 19 Motilal Oswal clients of one advisor code. The workbook's run used no slab there, while the roster salary and brokerage give 4%. `npm run test:engine` prints the line.
- The spreadsheet reader on npm (`xlsx` 0.18.5) has two known weaknesses when it reads a file made to attack it, and npm has no fixed version. So every workbook is read in a separate worker under a time limit, and only operations, accounts and head roles can upload. The publisher ships patched builds from its own site, for example `npm i https://cdn.sheetjs.com/xlsx-0.20.3/xlsx-0.20.3.tgz` (check docs.sheetjs.com for the current one). That build is not tested with this code yet; run `npm test` after switching.
- In a browser, the route is recorded while the app is open. With the screen off it needs the Android app in `mobile/`, which was built and checked here as far as possible without a phone, but not yet run on one.
- Face matching at check-in runs on the server with an open face model (nothing is sent out). Its accuracy could not be measured here without real faces: try it with your own photo and a colleague's before relying on it.
- Live bank balances need the firm's account with an Account Aggregator partner (Financial Information User onboarding). Everything around it is built and tested against a stand-in of Setu's API; until the account exists, the latest bank statement is used.
- The map uses OpenStreetMap tiles and needs an internet connection in the browser.
