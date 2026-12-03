# SMS Center setup

SMS Center is available to admin and super-admin users under Communications. It keeps SMS jobs separate from the email outbox. No SMS is sent merely by configuring the API token: campaigns require an admin's preview and confirmation, and automatic workshop reminders are disabled by default.

## Configure Text.lk

1. Set `TEXTLK_API_TOKEN` as a server-side environment variable in the app and worker deployment. Never prefix it with `NEXT_PUBLIC_`, commit it, or paste it into a template.
2. Make sure `NEXT_PUBLIC_APP_URL` is the production HTTPS origin. Application and booking links are generated only when exactly one available matching form is found; invitation-only application forms do not currently receive a generated SMS link.
3. In SMS Center → Settings, save an approved Text.lk sender ID and a daily estimated unit limit. The optional unit price is only used for an estimate; confirm actual rates with Text.lk.
4. Add an active template for each reminder type in Templates. Before a campaign, review its messages, enter an authorized test phone and choose **Send test SMS**. The test contains the first recipient's actual personalized content, uses SMS units, and does not send or mark the campaign recipients contacted. Check History for the test status before confirming the campaign.
5. Run the existing protected queue worker as described in `docs/VERCEL_HOBBY_SETUP.md`. It processes SMS even when the email queue is idle. A configured API token is required for the SMS worker to run.

Provider acceptance is not proof of handset delivery. Timeouts and other ambiguous responses are marked uncertain; check Text.lk before resolving the status in History. Only mark a message not accepted after confirming that with the provider; it may then be selected for a new campaign. The app does not currently retrieve delivery receipts. History supports filters and pages, and CSV export of up to 5,000 matching rows; phone numbers are masked. Searching by phone requires the full number or a matching substring. Direct-number campaigns are not associated with student records.

SMS job history is automatically removed 90 days after creation, including unresolved jobs, when the protected queue worker next runs. Queued and actively sending jobs are first expired or reconciled safely; they are not deleted while still in flight. A one-way campaign marker remains for one-off automatic reminders to prevent resending after the corresponding history is deleted. This policy applies to SMS jobs, not student admission records, exports already downloaded, provider records or existing backups; manage backup retention separately.

## Campaign safety and scheduling

The Campaigns tab shows message counts, SMS worker activity, and pause, resume and cancel controls. Pause and cancel affect queued jobs; an already-claimed SMS may still be sent. Messages expire 24 hours after their intended send time. Workshop-tomorrow reminders expire at the end of the Sri Lanka reminder day, whichever comes first. These rules also apply to older queued messages on the first worker run after upgrading. Expiry and cancellation never recall an SMS already sent to Text.lk.

Staff can schedule a campaign up to 30 days ahead using Sri Lanka time. Scheduled messages count against the estimated unit limit for their scheduled day and are checked again when dispatched. The scheduler must run at or after the requested time; it does not guarantee exact-time delivery. The worker stops dispatch after ambiguous provider responses, authorization errors, throttling or server errors and waits 15 minutes before processing other messages. Uncertain messages are never retried automatically.

The preview warns when the same number appeared in a different active or recent campaign within the configured window. This is an advisory and does not block different messages. Same-recipient pending or recent sends within the same reminder type retain their existing block. Only super admins can change SMS settings. The worker warning indicates pending work not recently processed, not proof that the scheduler is alive during idle periods.

Templates can be deleted after confirmation. An active automatic workshop reminder template must first be replaced in Settings. Deletion does not cancel messages already queued and does not remove delivery history.

Templates can be labelled Tamil or English; staff explicitly choose the intended template and the app does not infer a student's language. An active automation template can be edited only by a super admin and cannot be archived, changed to a different reminder type or deleted until the automation is changed.

For Direct numbers, import a CSV, XLSX or XLS file locally in the browser (first worksheet only, maximum 2 MB and 2,000 rows). Choose the phone column, review invalid, duplicate and restored-leading-zero counts, and explicitly apply the valid numbers to the editable recipient list. A campaign accepts at most 500 distinct numbers; larger lists need separate files or campaigns. Formula cells are rejected. Uploading does not queue SMS. Direct numbers are not matched to candidate records, so use an active shared template without personal, form or workshop variables; a shared template from another reminder type can also be selected.


## Shared Google Sheet for direct numbers

Connect the intended Google account in Google Integrations first. In SMS Center, choose Direct numbers and upload a file. A super admin can create the shared **SMS Center Valid Numbers** spreadsheet once; its `SMS Numbers` tab is dedicated to these numbers. After reviewing the preview, an admin or super admin can press **Save valid numbers to Google Sheet**. This is separate from applying numbers to a campaign or sending an SMS. The Sheet can accept all valid numbers from one upload, even if the upload exceeds the 500-recipient campaign limit.

The server validates mobile-number format again and checks the sheet before appending. It reports how many numbers were added and how many were already present; repeated numbers in the file are excluded in the preview. Format validation does not establish that a number is active or that its owner consented to contact. Keep `Phone number` in A1 and avoid direct edits while a save is running. The app serializes its own saves, but cannot prevent concurrent edits by people or other applications in Google Sheets. If a save is unconfirmed, check the sheet, wait two minutes and retry the same preview. If sheet creation is unconfirmed, check Google Drive first; a super admin can recover the created sheet by URL or reset creation after confirming there is no sheet.

The spreadsheet belongs to the connected Google account and is subject to its sharing and retention settings. It is not included in the automatic 90-day SMS history cleanup. Restrict Google Drive sharing and delete numbers there when they are no longer needed.

Application and workshop booking placeholders use a shorter same-domain `/s/` form link where that is shorter than the existing link. The short code is based on the form's stable ID and redirects to its current slug; existing form links remain valid. The short link does not bypass the form's existing access checks. When no single available form can be identified, no link is generated and preview requests using that variable are rejected.

## Workshop automation

Create an active `Workshop tomorrow` template using workshop variables, select it in Settings, select the workshops to enable, set a Sri Lanka local send time and enable automation. Only confirmed bookings created by the scheduled time are eligible. Late bookings should be reviewed and sent manually. Changes or cancellations before dispatch cause a queued reminder to be skipped when its content or eligibility no longer matches. Each scheduled booking gets at most one automatic queue record per day, including skipped jobs that require review.

The worker must be invoked regularly; it sends after the configured time when it next runs, not at a guaranteed exact minute. Automated reminders are constrained by the daily estimated unit limit. Queue history shows preparation failures, including missing template values or the limit being reached.

Optional booking confirmations and marked-absence follow-ups are also off by default. When enabled, the worker checks the selected workshops once daily at the configured workshop send time. This includes existing upcoming bookings and existing marked absences from workshops ended in the last seven days, not only new records. Each booking can receive one automatic message per type; recently contacted numbers wait for a later scan. The absence follow-up never treats an unmarked attendance record as absent. If booking, workshop or attendance changes before dispatch, the worker skips a no-longer-eligible job. Review selected workshops and templates before enabling these options.

## Application automation

Application reminders are disabled by default. A super admin can select active intakes, an active application-pending template, a minimum age in days and a Sri Lanka send time. The worker scans once per day and creates at most one automatic reminder per registration, including skipped jobs that require review. It rechecks whether the application remains pending before dispatch. If a candidate was recently contacted, automation waits for a later scan. A skipped preparation or cancelled job is not automatically recreated; staff should review the history and, where appropriate, send a new manual campaign.

## Cost and limits

The preview uses a GSM-7 / Unicode segment estimate; the provider's actual encoding and billing are authoritative. The configured unit cap limits estimated queued units and checks attempted units before sending; it is not a guarantee of the provider's actual bill. A message is limited to six estimated segments, and a manual campaign to 500 distinct numbers. Daily boundaries follow Asia/Colombo.

The template editor counts placeholders literally, so its estimate can differ from the final personalized message. Review the character units, remaining units and segment count for each actual recipient in the preview. GSM-7 allows 160 units in a single part and 153 per part in multipart messages; Unicode allows 70 and 67 respectively. Extended GSM symbols and supplementary Unicode characters can use two units, and a character cannot be split across parts.

Application pending, invitation sent without any confirmed workshop booking, confirmed workshop bookings, marked absence, unmarked attendance after a workshop, tomorrow's confirmed bookings, and direct numbers are supported. The unbooked list requires a sent, candidate-linked email with the workshop invitation template. Unlinked, custom or historical invitations without reliable metadata cannot be established and are omitted. An acceptance does not mean the candidate read the invitation.

For a workshop-related list, choose a workshop to see confirmed seat usage and its Google Sheet sync summary. To connect a sheet, open that workshop's settings, select a dedicated spreadsheet tab and enable sync. The tab name can be set to the workshop's name; distinct workshops require distinct tabs. Existing connections are not changed automatically. "Select all eligible filtered" selects at most 500 matching rows; changing filters clears the selection. Review the selected count and message preview before sending. An unmarked attendance record is not treated as an absence.

Interview, exam and result reminder cohorts and delivery receipts are not included yet. The email status filter is the latest associated email job status, not evidence the student read the email.
