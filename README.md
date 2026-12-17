# DMS Gmail Auto Upload — staged integration

Status: code and mocked tests only; not deployed or enabled. No real report rows,
mailbox credentials, API tokens, or service-account keys belong in this repository.

## Behaviour
- Reads only the configured owner's Gmail mailbox, today's authenticated messages
  from the known BI reports sender with exact DH subject/wallet and matching XLSX.
  Aligned Google-verified DKIM + DMARC are required; suspicious mail is skipped.
- Morning uses the newest valid Morning message. DMS has one combined intraday
  report, so Noon, Afternoon, Evening and Night replace it in stage order (never
  upload the Morning file there). If multiple stages arrive before a run, only
  the newest is needed for the current view.
- Next-day target/achievement history uses the existing DMS previous-day
  convention. Row chunks, DSO shards, metadata, metrics and live signal are
  committed in a single atomic Firebase multi-location update and verified.
- Authenticated dry run reads current metadata but cannot mutate the database.
  Live upload is off unless both Worker and Apps Script switches are enabled.
- The worker rejects malformed headers, wrong DH/date, duplicate agents and
  unexpected large row-count drops. It rejects stale/duplicate messages and
  skips safe manual or newer current reports. No report is deleted.
- The producer serializes trigger runs with a ScriptLock. The API rechecks the
  current metadata before publishing. This is **not** a distributed transaction
  with the existing manual upload mechanism: pause auto sync before manual
  report uploads. Do not activate multiple uploader projects concurrently.
- In the owner's Drive, each Excel file is temporarily converted to a private
  Sheet, then that script-created temporary file is deleted in a finally block.
  The original Gmail attachment is never changed. Apps Script logs only result
  type/status/count, never rows or tokens. Failed scheduled executions appear
  in Apps Script executions and standard trigger failure notifications.

## Deployment checklist (owner access required)
1. Create a **new** Cloudflare Worker, not the existing DMS login or attendance
   Worker. Use `auto-report.wrangler.toml` and the current repository
   `server/firebase-service.mjs`. Keep `DMS_AUTO_REPORT_ENABLED=false`.
2. Configure encrypted Worker secrets `FIREBASE_SERVICE_ACCOUNT` (the correct
   DMS project, a private service identity) and `DMS_AUTO_REPORT_TOKEN` (new
   random secret, at least 43 URL-safe characters); set private config
   `DMS_AUTO_REPORT_DH_WALLET`. Review the service-account IAM privileges.
   These values go only in authenticated secret settings, never source/chat.
   The backend uses the Firebase service account; only the fixed report paths
   are exposed by the token-protected endpoint, not arbitrary DB access.
3. In the owner's Nagad Gmail, create a private Google Apps Script project.
   Copy `dms-auto-mail.gs` and the `appsscript.json` manifest. Enable Advanced
   Gmail API v1 and Drive API v3 (and corresponding APIs for standard Cloud
   projects). The manifest limits Gmail to read-only, Drive to script-created
   files and Sheets to read-only.
4. In Script Properties enter `DMS_UPLOAD_URL` (actual Worker HTTPS URL ending
   /report/upload), `DMS_AUTO_REPORT_TOKEN`, `DMS_DH_WALLET`,
   `DMS_GMAIL_ADDRESS`, `DMS_ENABLED=false`. The owner authorizes the script
   under the correct account. Do not paste keys into the Apps Script source.
5. When a current-day report exists, execute `dryRunDmsAutoMail`. It verifies
   real mailbox authentication, conversion, source data schema, private DB
   authorization, and safety checks, but never writes a report. Verify its
   returned row count/skip reason and check the live DMS data remains unchanged.
6. Only after a successful dry-run and a backup, set the Worker enabled switch
   to true and Script Property `DMS_ENABLED=true`. Run `syncDmsAutoMail` once,
   inspect Morning/combined report and the achievement dashboard, verify row
   counts, then run `installDmsAutoMailTrigger`. It checks every 10 minutes.
   No login page, admin password, attendance system or Firebase client rules
   need modification. Schedule uses Asia/Dhaka.
7. Emergency stop: set Worker `DMS_AUTO_REPORT_ENABLED=false`; run
   `pauseDmsAutoMail` and revoke/rotate the dedicated token if required. Restore
   prior report only via authorized Admin workflow; don't delete old chunks.

## Verification before production
Run `node --test server/auto-report/auto-report.test.mjs server/auto-report/auto-mail.test.mjs`
from the repo. Unit tests use synthetic rows and mock Firebase/Gmail. They do
not demonstrate that Apps Script APIs, Worker secrets, Firebase credentials
or live upload are configured. Real-day dry-run and one owner-reviewed live run
are mandatory. Excel conversion may alter formatting of numeric cells; compare
a real fixture's first sheet values and row count with the current DMS UI before
enabling. Strict checks intentionally reject ambiguous/unexpected formats.

Official deployment references:
- https://developers.cloudflare.com/workers/wrangler/commands/workers/
- https://developers.google.com/apps-script/advanced/gmail
- https://developers.google.com/workspace/drive/api/guides/manage-uploads
- https://developers.google.com/apps-script/reference/script/clock-trigger-builder.html
