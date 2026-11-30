# K Extension - Chrome Web Store listing and review answers

Everything the Chrome Web Store forms ask for, ready to paste. K ships on Chrome and Brave
only (owner, 2026-10-31): Brave installs straight from the Chrome Web Store, so one listing covers
both.

| | |
|---|---|
| Upload | `packages/k-extension-<version>-chromium.zip`, built with `npm run package` (it also writes Firefox files; ignore them) |
| Developer dashboard | https://chrome.google.com/webstore/devconsole |
| Privacy policy URL | **https://home.kachat.app/privacy/** - Cyber Ventures LLC's one policy for every KaChat app; it names the K Extension. Before submitting, have it also name Trestly (trestly.io, api.trestly.io), Yahoo Finance, Gate.io, unavatar.io and the social sites .kachat profiles link to (see Data usage below) |
| Every update | raise `version` in `public/manifest.json` and `package.json` together; the store refuses a version it has already seen |
| Swap | works once the store's item ID (dashboard, after the first upload) is in `KAPAY_EXTENSION_IDS` on the desktop.kachat.app Pages project, followed by a redeploy (KaChat-Desktop Build 261, docs/CLOUDFLARE_PAGES.md). Until then Swap says "not available right now" |

## Store listing tab

**Name:** K Extension

**Summary (max 132 characters):**
K, the Kaspa wallet. Send and receive KAS, manage addresses and usernames, and connect to Kaspa websites.

**Category:** Productivity > Tools (there is no finance category).

**Language:** English

**Description:**

K brings the wallet from the K app to your browser. Your 12 or 24 words open the same addresses
as K on iPhone and KaChat on Android and desktop.

- Create a new account in one tap, or import one from most Kaspa wallets with its 12 or 24 words:
  K finds which kind of wallet they came from
- Back up your 12 or 24 words step by step, with a check that your paper copy is right, and a
  Backup Hygiene check every six months
- Send Kaspa step by step: a keypad for the amount, .kachat username lookup, Max, coin
  control, a review with Normal / Fast / Priority fees, and swipe up to send
- A fresh receiving address every time, and Manage Addresses for your spending addresses:
  generate, discover, rename, hide and set the primary
- History, coins (UTXOs) and Compound for every address
- kUSDT, the dollar stablecoin on Kaspa bridged by Trestly: balances, send and receive it, combine
  its coins, swap KAS and kUSDT through Trestly's pool (you approve each swap), and open Trestly's
  site
- Contacts: save the people you pay by address or name
- Your Usernames: your .kachat names, and claim one
- Cold Storage: watch a KasSigner account by its kpub, and its quantum-resistant addresses, and send
  from it by signing on the device - the transaction goes out and the signature comes back as
  animated QR codes
- Portfolio: up to five portfolios of buys and sells, price and value charts, profit and loss,
  CSV import/export, and import from any Kaspa address
- Several accounts in one wallet
- Connect to Kaspa websites: they ask, you approve every connection, payment and signature
- Your 12 or 24 words are encrypted with your password and never leave your computer
- No accounts, no tracking, no ads

K is self-custody: only you hold your keys. Keep your 12 or 24 words written down and
safe - they are the only way to restore your wallet.

**Graphics:**

- Store icon: 128x128 - `public/icons/k-128.png`
- Screenshots: 1280x800, one to five - `store-assets/screenshots/` (see Screenshots below)
- Small promo tile (optional): 440x280

## Privacy practices tab

**Single purpose:** A Kaspa cryptocurrency wallet: hold keys locally, show balances, send and
receive Kaspa, manage .kachat usernames, and let Kaspa websites request payments and
signatures with the user's approval.

**Permission justifications:**

- `storage` - Stores the password-encrypted wallet (the 12 or 24 words), account names, derived
  public addresses, contacts, portfolios, settings and connected websites in the browser.
- `alarms` - Locks the wallet automatically after the auto-lock time the user chooses, and
  schedules the clipboard clear below.
- `offscreen`, `clipboardWrite` - 30 seconds after the user copies their 12 or 24 words or a
  private key, an offscreen page clears the clipboard (the popup has closed by then).
- `clipboardRead` - the Paste buttons: a recipient's address, a kpub, a portfolio address or the
  user's own 12 or 24 words when importing. The clipboard is read only when the user clicks Paste,
  and what it holds is only put in that field.
- Host permission `indexer.kachat.app` - KaChat's own indexer: .kachat names (look up, claim,
  offers, set the primary name) for the user's addresses. The request carries those public addresses.
- Host permission `api.kaspa.org` - Kaspa REST API: transaction history and address usage.
- Host permissions `*.kaspa.green`, `*.kaspa.red`, `*.kaspa.stream`, `*.kaspa.blue` -
  the public Kaspa node resolver and nodes, for balances and sending transactions.
- Host permission `api-tn10.kaspa.org` - the testnet-10 REST API, used only when the user turns on
  Testnet in Settings.
- Host permission `api.coingecko.com` - the Kaspa price in the user's currency and the
  Portfolio's price history.
- Host permissions `api.gateio.ws`, `query1.finance.yahoo.com` - Portfolio: long-range KAS price
  history (fallback) and the comparison charts (VOO, gold, silver).
- Host permissions `api.trestly.io`, `testnet.trestly.io` - Trestly's kUSDT API: the kUSDT coins
  the user's own addresses hold (each checked on a Kaspa node before it counts), and the pool's
  state when the user swaps KAS and kUSDT.
- `offscreen` also - when trestly.io asks a connected wallet for its balances, an offscreen page
  reads that one address's KAS and kUSDT from a Kaspa node (the popup may be closed then).
- Content scripts on `https://*/*` (and localhost) - provide `window.kachat`, the interface Kaspa
  websites use to ask the wallet for a connection, payment or signature. The scripts only relay
  those requests; they do not read or change page content, and the wallet uses this access for
  nothing else. Every request needs the user's approval in the wallet.
- Optional host permission `https://*/*` - never requested up front. The wallet asks for one
  origin at a time, only after the user taps to allow it:
  - `desktop.kachat.app`, KaChat's relay to ChangeNOW, when the user opens Swap (swap KAS for
    another coin; the user pays the ChangeNOW deposit address themselves);
  - a custom Kaspa REST API or .kachat names indexer the user types into Settings.

**Remote code:** No. All code, including the Kaspa WebAssembly module, kUSDT's transaction
builder (a WebAssembly module checked against its pinned SHA-256 before it compiles) and
Trestly's pool code for KAS/kUSDT swaps (a pinned JavaScript file, run in its own worker, which may
reach only Trestly's API and the public Kaspa nodes), is in the package. (`wasm-unsafe-eval` in the CSP lets the bundled WebAssembly compile; nothing is fetched
and run.)

**Data usage:** tick "Financial and payment information" (public blockchain addresses) only.
Public Kaspa addresses are sent to the Kaspa network and the APIs above to show balances and send
transactions, and the user's chatting address is sent to KaChat's indexer (`indexer.kachat.app`)
to read its .kachat names, and the user's own addresses are sent to Trestly's API
(`api.trestly.io`) to read the kUSDT they hold. A swap with ChangeNOW sends its amounts and the
user's receiving and refund addresses on the other chain to ChangeNOW through KaChat's relay
(`desktop.kachat.app`). On trestly.io, a card buy the user starts shares K's Ethereum address and,
after the user approves it, a USDC permit signature with Trestly, and K reads that order's amount
from trestly.io. A .kachat profile's linked social handles are looked up on the sites they name
(and unavatar.io for the picture) only when the user opens that profile. Nothing else is sent, nothing is stored about
the user, and the address is not sold, not used for unrelated purposes and not used for
creditworthiness. Like any web request, these services see the user's IP address. Tick all three
certifications (not sold to third parties, not used for unrelated purposes, not used for credit).

## Distribution tab

- Visibility: Public (or Unlisted for a first test release: installable from the link only)
- Regions: all regions

## Screenshots

1280x800 PNGs in `store-assets/screenshots/`, taken from the wallet opened as a tab
(`popup.html?view=tab`) on an empty test account, dark mode: the Wallet home screen, Send Kaspa,
Manage Addresses, Cold Storage, and Portfolio. Upload them in that order. Keep brand names out of
them: the .kachat Marketplace lists names like "disney" and "instagram" for sale, which a reviewer
can read as trademark misuse, so it is not among them.
