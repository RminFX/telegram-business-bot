# Business owner guide

The code is ready for local validation and installation, but live deployment, message delivery, and operational recovery still require real-account verification. Do not use real customer data or payments until that verification is complete. The management panel currently uses tomans for prices.

## Overview

```mermaid
flowchart LR
  A[Prepare accounts] --> B[Install infrastructure]
  B --> C[Configure the bot]
  C --> D[Review settings]
  D --> E[Test before use]
```

Use a separate bot, hosting account, and installation folder for each business. You may install it yourself or have an installer assist; the owner should retain control of the accounts and backups. Free quotas are limited, so check the terms and potential charges for your account before deployment.

Cloudflare's published free allowances currently include 100,000 Workers requests per day and, for D1, 5 million rows read and 100,000 rows written per day. These are account allowances, not a guaranteed number of bookings; other applications on the same account also consume them. Limits and terms can change. Before installation, check the official [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) and [D1 limits](https://developers.cloudflare.com/d1/platform/limits/). The owner should verify the account plan and possible charges before deployment.

## 1. Prepare

- An owner-controlled Cloudflare account with an active `workers.dev` subdomain.
- A bot created with BotFather and its token; enter the token only into the local setup tool.
- The main administrator's **numeric** Telegram ID and access to that Telegram account.
- A computer with Node.js 22.19 or later, npm, and internet access. Direct Windows execution is not supported; use WSL.

Do not put passwords, bot tokens, or confidential files in chats or public repositories. If an installer needs account access, use the service's limited, revocable access mechanism.

## 2. Set up infrastructure

1. Open a separate project folder and run `npm run setup` in its terminal.
- Before a live installation, run `npm run preflight` to check the migration sequence, source syntax, and local tests.
2. Select Persian or English and review the prerequisites.
3. Enter a new Worker name, the account subdomain, the numeric administrator ID, and the bot token. The token is hidden while typing.
4. Re-enter the Worker name. When prompted, sign in to Cloudflare and enter that account's Account ID.
5. The installer creates the database and applies its schema. Re-enter the Worker name before deployment. The new connection replaces the bot's existing webhook.
6. Read the completion and key-backup instructions. If setup stops, consult `README.md` before resuming the same installation; use a different folder for another business.

`local-data/setup-state.json` contains the key needed to recover gift-card codes. Keep a confidential, secure copy outside Git. The data backup and this key backup are separate. For an operational D1 restore, validate the file locally first and then run `node scripts/restore-d1.mjs BACKUP.json local-data/wrangler.json --confirm`; this replaces D1 data and requires a second backup.

## 3. Configure the business in Telegram

1. Open the bot from the main administrator account and send `/start`.
2. Choose «زبان / Language» and select English if preferred. Choose Management, then Initial setup.
3. Enter the business name, support contact, payment instructions, and deposit percentage one at a time.
4. Optionally enter a new branch and a service with its duration and price; choose Later to skip either.
5. Review the summary and select Confirm and save. Information stays in a draft until confirmation. Repeating setup with a branch or service name creates a new entry.
6. In Management, open Dashboard, select English there if needed, then review Setup check. This check does not test the live connection or payment.

Open the sections for services, branches, therapists, packages, gifts, policies, and branding as needed. Do not put a private address in public branch information. Add social links and a logo in the branding and business information settings.

## 4. Daily work

1. Open «درخواست‌ها» (Requests) in the dashboard and refresh the list.
2. Coordinate the time and location with the customer. For a customer-location service, enter the travel cost; the customer must first accept it in «درخواست‌های من» (My requests).
3. Verify the receipt and amount outside the bot, then approve the specific receipt or request follow-up. Record the appointment time separately.
4. Record and check verified service payments in the request details. Approving a receipt alone does not fill the service payment ledger; bank refunds are not automatic.
5. For a package, register members and sessions in the purchased-packages section. For a gift card, check its code before recording its use and location. Travel costs for packages and gifts are agreed separately.

Branch managers can access only their authorized branches' requests and must first send `/start` to the bot. Product price changes do not alter previous purchases.

## 5. Backups and troubleshooting

- Download the data file from «خروجی پشتیبان» (Export backup) and store it securely. It can contain customer information and receipt identifiers.
- The existing restore tool only checks restoration into a new local SQLite file. Direct operational restoration to Cloudflare has not been completed or tested.
- If the dashboard does not open, check that you are using the main administrator account and opened it from the bot. Branch managers use «پنل شعبه» (Branch panel).
- If a notification does not arrive, check connectivity and «پیام‌های ارسال‌نشده» (Unsent messages); delivery is not guaranteed. Coordinate with the customer.
- Send `/cancel` to leave the current flow. Cancelling a request awaiting a receipt may cancel that request; investigate any payment manually.

The customer form, bot conversation, branch panel, and management dashboard each have language controls. Some conversation messages and dashboard controls are still being translated. Business-specific names and content are not translated automatically.
