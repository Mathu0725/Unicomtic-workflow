# UTICX WhatsApp Center — முழு implementation plan

தயாரித்த தேதி: 11 December 2026. இது project code மற்றும் கிடைத்த setup விவரங்களை அடிப்படையாகக் கொண்ட திட்டம்; implementation அல்லது deployment முடிந்தது என்று அர்த்தமல்ல.

## 1. நோக்கம் மற்றும் release கொள்கை

UTICX admin-ல் WhatsApp போன்ற எளிய inbox, staff replies, Meta templates, மாணவர் audience filters, தனி number test, image/buttons, bulk campaigns மற்றும் registration/workshop automations ஆகியவை ஒரே இடத்தில் வேலை செய்ய வேண்டும். Confirmation/reminder மற்றும் staff replies இரண்டும் முதல் functional release-ல் வேண்டும். ஒவ்வொரு automation-மும் ஆரம்பத்தில் OFF. Admin வெளிப்படையாக ON செய்யும் வரை automatic message அனுப்பக் கூடாது. Campaign-களும் தானாக launch ஆகாது.

## 2. தற்போதைய நிலை

| பகுதி | Project-ல் காணப்பட்ட நிலை |
| --- | --- |
| Inbox | Incoming messages, search, unread, recent activity மேலே; chat ஒன்றுக்கு சமீபத்திய 100 messages. Staff reply மற்றும் media display இல்லை. |
| Webhook | Verify token, app-secret HMAC validation, account/phone binding, incoming message duplicate check உள்ளன. `messages` field மட்டுமே ஏற்கிறது; மற்ற subscribed fields-க்கு 400 தருகிறது. |
| Connection | API/phone status மற்றும் webhook delivery observation தனித்தனியாகக் காட்டுகிறது. Credentials இருப்பது delivery proof அல்ல. |
| Templates | Meta-விலிருந்து list மற்றும் text template/button submission உள்ளன; image header creation/sending இல்லை. |
| Audience | Intake, district, registration, application, workshop, booking மற்றும் attendance filters; consent eligibility preview. 25 rows pagination local commit `219257b`-ல் உள்ளது; live deployment உறுதிப்படுத்தப்படவில்லை. Server இன்னும் முழு platform snapshot-ஐ load செய்கிறது. |
| Automations | ஐந்து OFF labels மட்டும்; switch, sender, scheduling மற்றும் automation backend இல்லை. |
| Consent | Request/confirm/revoke logic உள்ளது; registration-ல் request பதிவு செய்யும் production wiring இல்லை. Number இருப்பது consent அல்ல. |
| Scheduling | `/api/cron/process-queue` மற்றும் email/SMS queue patterns உள்ளன. Production scheduler இயங்குகிறதா உறுதி செய்ய வேண்டும்; `vercel.json`-ல் cron configuration இல்லை. |
| Storage | Supabase `platform_state` snapshot; repeated full reads/writes மற்றும் WhatsApp history வளர்ச்சி மற்ற admissions வேலைகளையும் பாதிக்கலாம். |

முன்பு Meta app unpublished என்றும் webhook delivery unverified என்றும் பார்க்கப்பட்டது; release முன் மீண்டும் verify செய்ய வேண்டும். முன்பு App Secret tool output-ல் வெளிப்பட்டதால், rotate செய்தது உறுதியாகவில்லை என்றால் Meta-வில் rotate செய்து Vercel server secret-ஐ update/redeploy செய்ய வேண்டும். Secrets-ஐ chat அல்லது Git-ல் போடக்கூடாது.

## 3. UI மற்றும் navigation

`/admin/whatsapp`-ல் responsive tabs: **Inbox · Templates · Audience · Campaigns · Automations · Reports · Settings**. Header-ல் business number, connection state, webhook state, last verified time, refresh. Loading, empty, disconnected, permission denied மற்றும் error நிலைகள் தெளிவாக இருக்க வேண்டும். Mobile-ல் list/detail தனித்தனி view; keyboard navigation, accessible labels, contrast, Tamil/English text மற்றும் Colombo time காட்ட வேண்டும்.

### Inbox

- இடது பகுதியில் search, All/Unread filters, contact name/number, last message/time, unread count. புதிய inbound reply வந்தால் conversation மேலே; staff sends மற்றும் status updates-க்கும் activity order வரையறுக்க வேண்டும்.
- நடுவில் incoming/outgoing bubbles, date separators, sent/delivered/read/failed status மற்றும் reply-to context. Paginated message history; ஒவ்வொரு chat-க்கும் முழு history-ஐ ஆரம்பத்திலேயே download செய்ய வேண்டாம்.
- Composer: text, emoji, image/document attachment, template selector. Free-form reply அனுமதிக்கப்படும் window முடிந்திருந்தால் approved template தேர்வு செய்வதற்கான வழிகாட்டல். Send நேரத்தில் server மீண்டும் window, permission மற்றும் policy சரிபார்க்க வேண்டும்.
- வலது contact panel: student match, reference/intake, consent state, last inbound, assignment; உறுதி செய்யாத number-to-student match-ஐ உறுதியாகக் காட்ட வேண்டாம்.
- Media preview/upload; size/type restrictions, invalid file மற்றும் unavailable media நிலைகள். Support number `+94 74 003 0977` தனி contact option; WhatsApp voice calls automatic redirect ஆகிறது என்று கூறக்கூடாது.

### Templates

- Meta templates status (approved/pending/rejected/paused), category, language மற்றும் last sync. Template create/edit flow-ல் text, variables/examples, supported image header, Meta அனுமதிக்கும் quick reply/URL/phone buttons மற்றும் live preview.
- Submission Meta review-க்கு செல்கிறது; approval உறுதி செய்யாமல் send செய்ய வேண்டாம். Rejection reason கிடைத்தால் காட்டவும். Meta ஆதரவு, category, button/image constraints மற்றும் API version-ஐ implementation நேரத்தில் verify செய்யவும்.
- Template variable mapping: student name, reference, intake, workshop/date போன்ற allowlisted fields; missing value இருந்தால் அந்த recipient-ஐ skip செய்து காரணம் காட்டவும். Arbitrary expression/URL ஏற்க வேண்டாம்.

### Audience

- உள்ள filters-ஐ வைத்தே compact filter panel, search, reset, saved filter, 25-row server pagination, count மற்றும் clear excluded reasons. Eligibility totals முழு filtered set-ஐ குறிக்க வேண்டும்.
- Phone normalization/deduplication, consent scope, opt-out, valid data, blocked contact மற்றும் template requirements அடிப்படையில் eligible/excluded; campaign send நேரத்தில் மீண்டும் verify.
- Existing 25-row change response/UI pagination மட்டுமே; database-level pagination அல்ல. Database growth-க்கு indexed server-side queries தேவையான கட்டத்தை §8-ல் பார்க்கவும்.

### Campaigns மற்றும் ஒரு-number test

- Wizard: purpose → approved template → audience/filter → variable mapping → preview → single-number test → estimated recipient count/cost → send now/schedule. Test தனி action; மற்ற recipients-க்கு message போகக்கூடாது. Test number explicit authorization/consent, category மற்றும் Meta restrictions-க்கு உட்பட்டது; production sender மற்றும் Meta test sender வேறுபடுவதை UI காட்ட வேண்டும்.
- Image/header/buttons மற்றும் sample personalized preview. Test `accepted` என்பது delivered அல்ல; webhook delivery/read status தனியே.
- Campaign explicit confirmation, draft/scheduled/running/paused/completed/cancelled, per-recipient status/reason, bounded batch, pause/resume/cancel remaining. Pause/OFF ஏற்கனவே Meta-க்கு அனுப்பப்பட்ட அல்லது in-flight message-ஐ திரும்பப் பெற முடியாது.
- Duplicate numbers, missing variable, revoked consent, blocked contact, Meta rejection மற்றும் uncertain send state-ஐ தெளிவாகக் காட்டவும்; uncertain delivery-ஐ தானாக மீண்டும் அனுப்பி duplicates உருவாக்க வேண்டாம்.

### Automations

| Automation | Trigger | Scope / தகவல் |
| --- | --- | --- |
| Registration confirmation | Registration வெற்றிகரமாக save ஆன பிறகு | Registration reference, name, intake |
| Application reminder | Admin வரையறுத்த deadline/time மற்றும் eligible application state | Reminder timing, applicable intake, cutoff |
| Workshop confirmation | Confirmed booking | Workshop, venue, time |
| Workshop reminder | Confirmed booking மற்றும் selected days/hours before | Cancellation/attendance/deadline check |
| Intake announcement | Admin explicit campaign/schedule | Marketing scope மற்றும் audience |

ஒவ்வொன்றுக்கும் OFF/ON, approved template/language, variable mapping, timing/timezone, eligible scope, daily limit, last run/status, test, audit history. Save draft மற்றும் enable தனி நடவடிக்கைகள். ON செய்யும்போது connection, approved template, consent wiring, scheduler health, limits validate; இல்லாவிட்டால் காரணம் காட்டி OFF-ல் வைத்திருக்கவும். Default **no historical backfill**: ON செய்த பிறகு நிகழும் eligible events மட்டும்; பழைய records-க்கு அனுப்ப explicit preview/launch தேவை.

OFF செய்தபின் புதிய jobs உருவாகக் கூடாது; ஏற்கனவே queued ஆனால் இன்னும் claim ஆகாத jobs-ஐ pause செய்யவும்; worker claim மற்றும் provider call முன் state/consent மீண்டும் சரிபார்க்கவும். In-flight/provider accepted messages-ஐ recall செய்ய முடியாது. மீண்டும் ON செய்யும்போது பழைய paused jobs தானாக அனுப்பப்படாமல் expiry/explicit resume விதி காட்டவும்.

## 4. Meta setup, policy மற்றும் பாதுகாப்பு

1. Business verification, app live mode, correct WABA/phone/token permissions மற்றும் messages subscription-ஐ Meta-வில் verify. Live webhook-க்கு உண்மையான inbound test; இதுவரை Connected எனக் காட்டுவது webhook proof அல்ல.
2. Signed webhook verify, intended account/phone check, timestamp/schema bounds, idempotent processing. `messages` அல்லாத subscribed fields-ஐ ஒவ்வொன்றாக audit செய்து support செய்யவும் அல்லது மற்ற consumers-ஐ பாதிக்காமல் subscription-ஐ மாற்றவும்; mixed payload மற்றும் duplicate/retry integration tests வேண்டும். Unknown events silently lose ஆகக்கூடாது.
3. Registration-ல் **updates** மற்றும் **marketing** consent தனித்தனியாக, unchecked by default; clear wording, source/version/time, withdrawal வழி. Existing confirmation/STOP handling-ஐ production flow-க்கு இணைத்து, owner verification தேவையை UI-ல் தெளிவுபடுத்தவும். Consent பெற்றதற்கான ஆதாரம் இல்லாத contacts-ஐ eligible என்று கருத வேண்டாம். Testing-க்கும் தேவையான policy பொருந்தும்.
4. Customer-service window-ல் eligible free-form response; window முடிந்தால் approved template. இவை மற்றும் Meta category, opt-in, pricing விதிகளை implementation நேரத்தில் current Meta documentation-ல் சரிபார்க்கவும்.
5. Existing server-side session/role checks-ஐ விரிவாக்கி view, reply, test, campaign launch, template manage, automation settings permissions பிரிக்கவும். Server-side authorization, input validation, origin checks, rate limits, encrypted HTTPS, access audit, no secrets/message content in logs.
6. Images-க்கு MIME/size validation, authenticated access, short-lived access, malware controls பொருத்தமான இடத்தில்; media URL-ஐ arbitrary fetch செய்ய விடக்கூடாது. Retention காலம் user இன்னும் தீர்மானிக்கவில்லை; எண்ணை ஊகிக்காமல் policy தீர்மானித்து deletion/export நடைமுறை அமைக்கவும்.
7. Meta MCP: இந்த session-ல் WhatsApp/Meta MCP tool கண்டறியப்படவில்லை. கிடைத்தால் தேவையான permissions/capabilities verify செய்து template drafting/submission-க்கு பயன்படுத்தலாம்; production integration server-side official Graph API-ஐச் சார்ந்தே வேலை செய்ய வேண்டும். MCP availability அல்லது approval guarantee என்று கருத வேண்டாம்.

## 5. Implementation order மற்றும் release gates

| கட்டம் | செய்ய வேண்டியது | முடிந்ததாகக் கருதும் சோதனை |
| --- | --- | --- |
| 0. Foundation | Main branch sync; audience pagination deploy; secret rotation verification; Meta live/subscriptions; worker health, Vercel/Supabase plan baseline. | Live inbound test UTICX-ல் தெரியும்; no unrelated field retry storm; current Git/deploy version உறுதி. |
| 1. Consent + reliable data | Consent UI/wiring, STOP/START handling, immutable evidence, precise eligibility; durable indexed WhatsApp storage strategy and migration. | No-consent/opt-out excluded; repeated webhooks idempotent; no admissions data loss; rollback tested. |
| 2. Core sending + inbox | Server-side send adapter, safe outbox, status reconciliation, 24-hour policy, one-number test; UI redesign, staff text replies. | Test to authorized number; accepted/delivered distinction; inbound reply appears at top; duplicate/timeout tests. |
| 3. Confirmations/reminders | Registration/workshop events, scheduler integration, five individual settings, default OFF, timing/approved template selection. | All OFF => zero sends; only enabled eligible event queues; OFF/pause race, dedupe, worker restart tests. Staff replies and confirmations/reminders ship together in first functional release. |
| 4. Templates + media | Image header, buttons, upload/preview, template state and image delivery handling. | Meta test approved template rendered correctly; safe upload/rejection and access-control tests. |
| 5. Campaigns | Audience snapshot/preview, personalized mapping, test, limits, send/schedule, pause/resume/cancel and reports. | Opt-out before dispatch prevents send; no duplicate on retries; totals, uncertain and failure states accurate. |
| 6. Operate and scale | Cost dashboard, alarms, retention/deletion, load tests and query improvements. | Logs redact data; quota monitoring works; measured latency/cost against baseline; backup/restore tested. |

கட்டங்களை ஒரே release-ல் இணைக்கலாம்; ஆனால் gates அனைத்தும் pass ஆக வேண்டும். எந்த கட்டத்திலும் auto-send இயல்பாக activate ஆகக் கூடாது.

## 6. Backend மற்றும் delivery விதிகள்

- Existing Next.js admin API authorization மற்றும் server-only Meta access token; access token browser-க்கு அனுப்ப வேண்டாம். API provider URL/version server-controlled; errors sanitize.
- Outgoing record: internal ID, sender/contact, purpose, template/version/language/variable snapshot, idempotency key, source event, campaign/automation ID, timestamps, Meta message ID, state. Personal data-ஐ தேவைக்கு மட்டும் வைத்திருக்கவும்.
- Durable state machine: draft → queued → claimed/sending → accepted அல்லது failed/uncertain → delivered/read if webhook confirms. Distinguish transient failures that are safely retryable from network timeout after a possibly accepted send; uncertain-க்கு reconciliation/manual review. Exactly-once across Meta/network guarantee செய்ய முடியாது.
- Stable unique event keys, atomic claim/lease and expiry; concurrent workers-safe; per-recipient consent/status recheck before claim and immediately before provider call. Scheduler/worker down என்றால் messages queued என்றே காட்டவும்.
- Meta status webhooks out-of-order/duplicates வரலாம்; event keys unique, monotonic reconciliation மற்றும் error reason retention. Admin updates and worker/webhook transactions must not overwrite each other.
- Existing sender absence, consent absence, pending approval, webhook unverified அல்லது rate limit காரணமாக send block ஆனது UI-ல் தெளிவாகக் காட்ட வேண்டும். User-specific rate/limits/configuration estimate-ஐ Meta account-ல் verify செய்ய வேண்டும்.

## 7. Cost control

- New dedicated server/project உடனடியாக உருவாக்க வேண்டாம். Existing queue scheduler-ஐ reuse செய்ய இயலுமா, அதன் real production schedule/capacity மற்றும் POST authentication-ஐ முதலில் verify செய்யவும்; Vercel Cron-ஐ சேர்க்க வேண்டுமானால் its GET/authorization behavior மற்றும் plan limits-க்கு பொருத்தமாக secure adapter தேவை. Scheduler நம்பகமாக இல்லாவிட்டால் பொருத்தமான alternative-ஐ usage/cost அடிப்படையில் தேர்வு செய்யவும்.
- தற்போதைய inbox 15-second visible-tab polling சுமார் 240 requests/hour/tab. List summaries மட்டும் fetch, selected conversation மட்டும் paginated load, hidden tab-ல் polling நிறுத்துதல், backoff மற்றும் later change-token/adaptive refresh. Freshness மற்றும் load trade-off UI-ல் தெளிவாக இருக்க வேண்டும்.
- Provider calls controlled batches; hard daily recipient cap, per-campaign estimate, admin-set budget/limit மற்றும் pause. Meta charges vary by country, template category and applicable current rules; confirmed recipient country mix, message counts, plan, Meta pricing இல்லாமல் fixed monthly total கூற முடியாது.
- Vercel Function invocation/compute, Supabase compute/database/egress/storage, media bandwidth மற்றும் Meta message charge தனித்தனியாக monitor. Existing plan and usage baseline first; usage limits/alerts set only where available. Avoid unnecessary media copies and infinite logs.
- Vercel Hobby personal/non-commercial use-க்கு என குறிப்பிடுகிறது; actual UTICX plan மற்றும் eligibility verify. Hobby cron once/day; business/near-real-time use-க்கு suitable plan/scheduler தேவைப்படலாம். Plan upgrade அல்லது new paid service user-க்கு தெளிவாகத் தெரிவிக்காமல் செய்ய வேண்டாம்.

## 8. Database மற்றும் migration

`platform_state` ஒரு முழு JSON snapshot ஆக இருப்பதால், UI pagination மட்டும் database load/egress-ஐ குறைக்காது; chat history, delivery events, campaign recipients மற்றும் job state-ஐ அதில் முடிவில்லாமல் சேர்ப்பது write contention/size செலவை அதிகரிக்கும். Existing students/registrations authoritative source-ஆக இருக்கும் வரை WhatsApp conversation/message/consent/jobs/campaign records-ஐ தனித்த indexed tables-ல் வைத்துக்கொள்ளும் design-ஐ அளவீட்டுடன் செயல்படுத்தவும். Student audience filtering-க்கு existing data access உண்மையில் indexed அல்ல என்றால், transactional migration/maintained read model தேவை; duplicate source of truth உருவாக்காமல் consistency/repair திட்டம் அவசியம்.

Migration முன் backup, RLS/role grants, only server-side privileged access, keyset pagination, message ID and event uniqueness, queue claim concurrency, historical data validation, staged cutover, reconciliation மற்றும் tested rollback. Indexes query patterns அடிப்படையில் மட்டும். Retention/deletion user தீர்மானித்த பிறகு enforce; arbitrarily purge செய்ய வேண்டாம்.

## 9. Testing மற்றும் release checklist

- Unit: filters, BSUID/phone conflict, consent revocation, variable mapping, time window/timezone, limits, state transitions, retry classification.
- Integration: signed/invalid/mixed/duplicate webhook, account mismatch, event order, authorized/unauthorized roles, concurrent queue claims, switch OFF race, worker restart, Meta timeout and response loss, failed template/media.
- UI: mobile/desktop, accessible controls, empty/loading/error, unread ordering, 25-row pagination, full campaign preview, send test action, automation defaults and blocked-enable reasons.
- Production smoke: configured sender number-க்கு தனி WhatsApp account-இலிருந்து inbound; UTICX inbox update; owner-authorized number-க்கு test and staff reply; actual delivered status webhook; default OFF-ல் no automatic send. Then small, explicitly launched campaign only after opt-in/limit checks.
- Build, typecheck, relevant tests, migration dry-run, deployment log, backup/rollback, administrator handover. Draft/preview-ல் real messages அனுப்ப வேண்டாம்.

## 10. தீர்மானிக்க வேண்டியவை

Implementation-ஐத் தடுக்காத preliminary choices: exact reminder timing மற்றும் deadlines, automation-க்கு templates/languages, per-day cap, staff permission matrix, media மற்றும் data retention period, actual Vercel/Supabase plan and current scheduler. செலவு estimate செய்ய expected monthly message count மற்றும் recipient countries தேவை. ஏற்கனவே user கூறிய support number `+94 74 003 0977`; production sender number-ஐ deployment-ல் மீண்டும் verify செய்ய வேண்டும். Meta voice call forwarding இந்த plan-ல் implemented என்று கருத வேண்டாம்.

## ஆதாரங்கள்

- [Meta WhatsApp Business Platform overview](https://developers.facebook.com/documentation/business-messaging/whatsapp/overview/)
- [Meta Webhooks setup and signature validation](https://developers.facebook.com/docs/graph-api/webhooks/getting-started/)
- [Meta message template reference](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-account/message_templates)
- [Vercel Cron frequency](https://vercel.com/i/event-driven-architecture)
- [Vercel Hobby plan](https://vercel.com/docs/plans/hobby)
- [Supabase egress usage](https://supabase.com/docs/guides/platform/manage-your-usage/egress)
