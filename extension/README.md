# DIC Wealth sign-in helper (browser extension)

What it does, for the person using it:
- On a vendor portal's sign-in page it fills the user name and password from the firm's credential vault. The
  password is never shown, and each use is logged against the person in the vault's usage review.
- Gets the OTP for that portal when the firm's phone or mailbox relays it, and fills it.
- Runs the portal's saved download steps (Admin > Credential vault > the portal > Download steps) and puts the
  report straight into the platform's uploader. Wherever a person must act (a CAPTCHA, a consent screen) the steps
  stop and say so; press Fetch the reports again to continue.

Install (Chrome or Edge, on each computer that needs it):
1. Open chrome://extensions, switch on Developer mode, press Load unpacked, choose this `extension` folder.
2. In the platform, open your name (top right) > Connect the browser helper, copy the code.
3. Click the helper's icon, paste the platform address and the code, press Connect.

Download steps are a list saved on the vault entry, for example:
[
  { "go": "/login" },
  { "fill": "#userid", "value": "username" },
  { "fill": "#password", "value": "password" },
  { "click": "#login", "navigates": true },
  { "human": "Type the CAPTCHA and press Sign in" },
  { "wait": "a#brokerage-report" },
  { "fetch": "a#brokerage-report", "name": "brokerage.xlsx" }
]
