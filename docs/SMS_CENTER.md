# SMS Center setup

SMS Center is available to admin and super-admin users under Communications. It keeps SMS jobs separate from the email outbox. No SMS is sent merely by configuring the API token: campaigns require an admin's preview and confirmation, and automatic workshop reminders are disabled by default.

## Configure Text.lk

1. Set `TEXTLK_API_TOKEN` as a server-side environment variable in the app and worker deployment. Never prefix it with `NEXT_PUBLIC_`, commit it, or paste it into a template.
2. Make sure `NEXT_PUBLIC_APP_URL` is the production HTTPS origin. Application and booking links are generated only when exactly one available matching form is found; invitation-only application forms do not currently receive a generated SMS link.
3. In SMS Center → Settings, save an approved Text.lk sender ID and a daily estimated unit limit. The optional unit price is only used for an estimate; confirm actual rates with Text.lk.
4. Add an active template for each reminder type in Templates. Before a campaign, review its messages, enter an authorized test phone and choose **Send test SMS**. The test contains the first recipient's actual personalized content, uses SMS units, and does not send or mark the campaign recipients contacted. Check History for the test status before confirming the campaign.
5. Run the existing protected queue worker as described in `docs/VERCEL_HOBBY_SETUP.md`. It processes SMS even when the email queue is idle. A configured API token is required for the SMS worker to run.

Provider acceptance is not proof of handset delivery. Timeouts and other ambiguous responses are marked uncertain; check Text.lk before resolving the status in History. Only mark a message not accepted after confirming that with the provider; it may then be selected for a new campaign. The app does not currently retrieve delivery receipts. History contains the most recent 250 jobs; phone numbers are masked there.

Templates can be deleted after confirmation. An active automatic workshop reminder template must first be replaced in Settings. Deletion does not cancel messages already queued and does not remove delivery history.

For Direct numbers, import a CSV, XLSX or XLS file locally in the browser (first worksheet only, maximum 2 MB and 2,000 rows). Choose the phone column, review invalid, duplicate and restored-leading-zero counts, and explicitly apply the valid numbers to the editable recipient list. A campaign accepts at most 500 distinct numbers; larger lists need separate files or campaigns. Formula cells are rejected. Uploading does not queue SMS. Direct numbers are not matched to candidate records, so use an active shared template without personal, form or workshop variables; a shared template from another reminder type can also be selected.

Application and workshop booking placeholders use a shorter same-domain `/s/` form link where that is shorter than the existing link. The short code is based on the form's stable ID and redirects to its current slug; existing form links remain valid. The short link does not bypass the form's existing access checks. When no single available form can be identified, no link is generated and preview requests using that variable are rejected.

## Workshop automation

Create an active `Workshop tomorrow` template using workshop variables, select it in Settings, select the workshops to enable, set a Sri Lanka local send time and enable automation. Only confirmed bookings created by the scheduled time are eligible. Late bookings should be reviewed and sent manually. Changes or cancellations before dispatch cause a queued reminder to be skipped when its content or eligibility no longer matches. Each scheduled booking gets at most one automatic queue record per day, including skipped jobs that require review.

The worker must be invoked regularly; it sends after the configured time when it next runs, not at a guaranteed exact minute. Automated reminders are constrained by the daily estimated unit limit. Queue history shows preparation failures, including missing template values or the limit being reached.

## Cost and limits

The preview uses a GSM-7 / Unicode segment estimate; the provider's actual encoding and billing are authoritative. The configured unit cap limits estimated queued units and checks attempted units before sending; it is not a guarantee of the provider's actual bill. A message is limited to six estimated segments, and a manual campaign to 500 distinct numbers. Daily boundaries follow Asia/Colombo.

The template editor counts placeholders literally, so its estimate can differ from the final personalized message. Review the character units, remaining units and segment count for each actual recipient in the preview. GSM-7 allows 160 units in a single part and 153 per part in multipart messages; Unicode allows 70 and 67 respectively. Extended GSM symbols and supplementary Unicode characters can use two units, and a character cannot be split across parts.

Application pending, invitation sent without any confirmed workshop booking, confirmed workshop bookings, marked absence, unmarked attendance after a workshop, tomorrow's confirmed bookings, and direct numbers are supported. The unbooked list requires a sent, candidate-linked email with the workshop invitation template. Unlinked, custom or historical invitations without reliable metadata cannot be established and are omitted. An acceptance does not mean the candidate read the invitation.

For a workshop-related list, choose a workshop to see confirmed seat usage and its Google Sheet sync summary. To connect a sheet, open that workshop's settings, select a dedicated spreadsheet tab and enable sync. The tab name can be set to the workshop's name; distinct workshops require distinct tabs. Existing connections are not changed automatically. "Select all eligible filtered" selects at most 500 matching rows; changing filters clears the selection. Review the selected count and message preview before sending. An unmarked attendance record is not treated as an absence.

Interview, exam and result reminder cohorts, delivery receipts, and automatic application reminders are not included yet. The email status filter is the latest associated email job status, not evidence the student read the email.
