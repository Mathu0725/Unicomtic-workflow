# Unicom TIC WhatsApp Integration Implementation Plan

**திட்ட தேதி:** 8 December 2026

**நிலை:** Receive-only webhook மற்றும் admin activity screen-ன் முதல் பகுதி செயல்படுத்தப்பட்டுள்ளது. Consent form, outbound sends, replies, campaigns, automation மற்றும் planned relational storage இன்னும் நிலுவையில் உள்ளன. இந்த integration production launch-க்கு தயாராகவில்லை.

**உறுதி செய்யப்பட்ட scope:** முதல் release-லேயே student confirmations/reminders, staff replies, bulk promotions மற்றும் new intake announcements வேண்டும்.

Unicom TIC admissions platform-க்கு **official Meta WhatsApp Cloud API** integrate செய்ய வேண்டும். Existing registrations, applications, workshop bookings, Email/SMS Center மற்றும் protected queue worker-உடன் இணைந்த WhatsApp Center உருவாக்குவது பரிந்துரை. முதல் release ஒரு institution மற்றும் ஒரு sending number-ஐ மையமாகக் கொண்டது. Direct Meta integration default; தற்போதைய WhatsApp Business App number-ஐ தொடர்ந்து mobile app-லும் பயன்படுத்த வேண்டுமானால், கீழே உள்ள coexistence பாதையை முதலில் தேர்வு செய்ய வேண்டும்.

## 1 முதல் release பயன்கள்

| பயன்பாடு | Student அல்லது staff அனுபவம் | Message வகை திட்டம் |
| --- | --- | --- |
| Registration confirmation | Registration reference மற்றும் அடுத்த படி | Utility candidate |
| Application received அல்லது status changed | விண்ணப்பம் பெறப்பட்டது அல்லது update உள்ளது என்ற அறிவிப்பு | Utility candidate |
| Application pending | தேர்ந்தெடுத்த applicants-க்கு completion reminder | Copy/context review; marketing default until approved otherwise |
| Workshop booking | Confirmed booking, date, time, venue, portal link | Utility candidate |
| Workshop reminders | Confirmed participants-க்கு configured 3-day / 1-day reminders | Utility candidate |
| Workshop changed அல்லது cancelled | பாதிக்கப்பட்ட bookings-க்கு புதிய விவரம் | Utility candidate |
| New intake மற்றும் course announcements | Marketing consent உள்ள audience-க்கு scheduled bulk campaign | Marketing |
| Workshop invitation மற்றும் re-engagement | இன்னும் book செய்யாத prospects-க்கு invitation | Marketing default |
| Student questions | Shared inbox-ல் staff reply; window முடிந்தால் template selector | Service அல்லது approved template |

இவை project-க்கான proposed classifications. **Meta-approved category மற்றும் final copy-தான் dispatch/billing-ல் authoritative.** Utility content specific user action/request-உடன் தொடர்புடையதாகவும் promotional intent இல்லாமலும் இருக்க வேண்டும்; promotion கலந்து இருந்தால் marketing ஆகும். Application reminder என்ற பெயர் மட்டும் utility eligibility தராது. [Meta template categorization](https://developers.facebook.com/documentation/business-messaging/whatsapp/templates/template-categorization)

Exam/interview schedules மற்றும் final-result notifications-க்கு அதே event/template framework பின்னர் extend செய்யலாம். OTP login, calling, groups, payments, WhatsApp Flows மற்றும் AI chatbot இந்த release-ன் deliverables அல்ல.

## 2 தற்போதைய project உடன் இணைப்பு

| தற்போதைய பகுதி | ஆய்வில் கண்டது | Implementation முடிவு |
| --- | --- | --- |
| Student record | `Student.whatsapp` optional; mobile number-மும் உள்ளது | WhatsApp contact + consent தனியாக நிர்வகிக்க வேண்டும் |
| Registration மற்றும் form submissions | Terms acceptance மற்றும் declarations உள்ளன | Terms acceptance-ஐ messaging permission-ஆக மாற்றக்கூடாது |
| SMS Center | Audience filters, preview, templates, history, direct import | UX patterns reuse; SMS template approval/status-ஐ WhatsApp-க்கு reuse செய்யக்கூடாது |
| Workshop notifications | Booking confirmation, reminders, current booking checks உள்ளன | அதே domain events-ல் WhatsApp notification intent சேர்க்க வேண்டும் |
| Storage | Current canonical data `platform_state` JSON snapshot; legacy relational tables உள்ளன | Legacy `students` table current truth என்று assume செய்யக்கூடாது |
| Queue | Email + Sheets outbox, தனி SMS queue, protected scheduler | WhatsApp தனி queue; shared scheduler-ல் bounded execution |
| Staff access | Next.js signed staff session; `admin` / `super_admin` roles | WhatsApp APIs server-side role checks; Supabase Auth user என்று assume செய்யக்கூடாது |
| Candidate access | Private email verification/session மூலம் sensitive portal access | WhatsApp number match-ஐ login authorization-ஆக பயன்படுத்தக்கூடாது |

Local code anchors: [store](../src/lib/data/store.ts), [admissions service](../src/lib/admissions/service.ts), [repository](../src/lib/data/repository.ts), [SMS Center](SMS_CENTER.md), [workshop notifications](../src/lib/workshops/notifications.ts), [scheduler](../src/lib/jobs/scheduled-queue.ts), [staff sessions](../src/lib/security/session.ts).

## 3 Meta விதிகளும் இந்த app controls உம்

Meta Business Messaging Policy page-ன் displayed update **23 September 2026**; இந்த plan-ல் 8 December 2026 அன்று கிடைத்த official documentation பயன்படுத்தப்பட்டுள்ளது.

| Meta requirement | App control |
| --- | --- |
| Recipient permission மற்றும் business identity | Consent evidence + Unicom TIC identity |
| Opt-out requests மதிக்க வேண்டும் | STOP / unsubscribe / staff-recorded suppression |
| Business initiation மற்றும் window-க்கு வெளியே approved templates | Backend template gate |
| Last user message-இலிருந்து 24-hour service window | Inbox timer + dispatch-time check |
| Automation-க்கு human escalation | Staff inbox + published support contact |
| Published privacy policy; applicable law | Privacy notice + access/retention process |
| Full personal ID/payment identifiers share/request செய்யக்கூடாது | NIC, bank/card data blocked; secure portal link |
| Negative feedback/policy violations காரணமாக restrictions வரலாம் | Quality alerts + pause controls |

[WhatsApp Business Messaging Policy](https://business.whatsapp.com/policy)

Website form submit செய்ததும், email திறந்ததும் அல்லது business template அனுப்பியதும் WhatsApp service window திறக்காது. Student WhatsApp-ல் reply செய்த நேரத்தை window calculation பயன்படுத்த வேண்டும். Window permission மற்றும் pricing தனித்தனி checks. [Meta sending messages](https://developers.facebook.com/documentation/business-messaging/whatsapp/messages/send-messages)

WhatsApp-specific checkbox எல்லா சூழலிலும் Meta-வின் கட்டாயம் என்று சொல்ல முடியாது: current opt-in guidance general business communication permission-ஐயும் அனுமதிக்கிறது. **இந்த project-க்கு explicit WhatsApp consent + தனி marketing checkbox என்பது நமது product design**, proof மற்றும் recipient expectations தெளிவாக இருப்பதற்காக. [Meta opt-in guidance](https://developers.facebook.com/documentation/business-messaging/whatsapp/getting-opt-in)

## 4 Consent மற்றும் பழைய contacts

Registration, application மற்றும் workshop forms-ல் இரண்டு optional, unchecked controls:

> **Admissions updates:** “Unicom TIC எனது registration, application மற்றும் workshop தொடர்பான updates/reminders-ஐ இந்த WhatsApp எண்ணிற்கு அனுப்ப சம்மதிக்கிறேன். STOP அனுப்பி நிறுத்தலாம்.”

> **Announcements:** “Unicom TIC புதிய intakes, courses மற்றும் workshop announcements-ஐ WhatsApp மூலம் அனுப்ப சம்மதிக்கிறேன். இது optional; எந்த நேரத்திலும் விலகலாம்.”

Consent இல்லாததால் application/booking fail ஆகக்கூடாது. Preferred language `Tamil / English / Sinhala` record செய்யலாம்; அனுப்பப்படும் ஒவ்வொரு language variant-க்கும் approved template இருக்க வேண்டும்.

Implementation rules:

- Scope, business, recipient number/identity, source form/submission, timestamp, displayed consent text/version மற்றும் withdrawal history save செய்ய வேண்டும். Raw IP கட்டாய field ஆக வேண்டாம்.
- `phone` மற்றும் `whatsapp` வேறாக இருந்தால் user தேர்ந்தெடுத்த WhatsApp எண்ணுடன் consent bind செய்ய வேண்டும். Number correction/new owner வந்தால் பழைய permission auto-transfer ஆகக்கூடாது.
- Existing students, Sheets imports மற்றும் CSV numbers அனைத்தும் ஆரம்பத்தில் `consent_unknown`; documented existing evidence review மூலம் மட்டும் eligible ஆகலாம். First release import-ல் consent date/source/text evidence mapping கட்டாயம்; checkbox மூலம் எல்லோரையும் opted-in என்று mark செய்யக்கூடாது.
- Legacy contacts-க்கு portal/email அல்லது ஏற்கனவே அனுமதிக்கப்பட்ட channel வழியாக preference link வழங்கலாம். Permission கேட்பதற்காக consent இல்லாத WhatsApp blast அனுப்பக்கூடாது.
- `STOP`, `UNSUBSCRIBE`, `நிறுத்து` போன்ற commands, quick-reply button, Meta marketing preference/opt-out events மற்றும் staff-recorded requests ஒரே suppression service-க்கு செல்ல வேண்டும். Free-text opt-out-களும் inbox-ல் staff action பெற வேண்டும்.
- Generic STOP எல்லா proactive WhatsApp sends-ஐ நிறுத்தும். “Stop promotions” marketing மட்டும் நிறுத்தும். Pending jobs cancel; ஒவ்வொரு dispatch-க்கும் latest suppression recheck. ஏற்கனவே Meta-விடம் accepted ஆன message-ஐ cancel செய்ததாக UI சொல்லக்கூடாது.
- மீண்டும் incoming question கேட்டால் அதற்கான staff support reply அனுமதிக்கலாம்; அதனால் recurring updates/marketing consent மீண்டும் enable ஆகக்கூடாது. Re-opt-in-க்கு புதிய explicit evidence வேண்டும்.
- Public form abuse தடுப்பதற்கு rate limits, repeated-number limits, suspicious submission checks மற்றும் user-initiated WhatsApp confirmation/linking flow சேர்க்க வேண்டும். Confirmation இல்லாமல் phone match மட்டும் வைத்து private applicant details காட்டக்கூடாது.

## 5 Meta account setup

1. Institution-owned Meta Business Portfolio, administrator access, accurate Unicom TIC display name, support email, HTTPS website மற்றும் published privacy page தயார் செய்ய வேண்டும். Account security-க்கு administrator 2FA மற்றும் number registration PIN பாதுகாப்பாக நிர்வகிக்க வேண்டும்.
2. Meta app-ல் WhatsApp use case சேர்த்து test sender/authorized test recipients மூலம் sandbox flow verify செய்ய வேண்டும்; production sender-ஐ தனியாக onboard செய்ய வேண்டும். [Cloud API setup](https://developers.facebook.com/documentation/business-messaging/whatsapp/get-started/)
3. Current account model-ல் **WhatsApp account (WAAC)** phone presence-ஐயும் **Messaging account** templates/billing-ஐயும் வைத்திருக்கிறது. Dashboard/API வழங்கும் portfolio ID, Messaging account/WABA-compatible ID, WAAC ID where exposed, phone-number ID ஆகியவற்றை தனியாக record செய்ய வேண்டும். IDs interchangeable அல்ல; rollout compatibility adapter-ல் handle செய்ய வேண்டும். [Meta account model](https://developers.facebook.com/documentation/business-messaging/whatsapp/whatsapp-business-accounts)
4. Direct integration-க்கு System User token; correct account assets மற்றும் `whatsapp_business_messaging`, `whatsapp_business_management` permissions. Setup/asset-management flow தேவைப்படும் `business_management` permission-ஐ scope review செய்து grant செய்ய வேண்டும். Token expiry/revocation/rotation operational owner-ஐ assign செய்ய வேண்டும். [Meta access tokens](https://developers.facebook.com/documentation/business-messaging/whatsapp/access-tokens)
5. Payment method, account timezone/currency, number verification/display-name status, publishing requirements மற்றும் required business verification tasks-ஐ dashboard-ல் முடிக்க வேண்டும். Green badge/verification எல்லா API test-க்கும் prerequisite என்று assume செய்ய வேண்டாம்; production readiness/limits actual account-ல் உறுதி செய்ய வேண்டும்.
6. இது Unicom TIC-ன் சொந்த business integration. மற்ற institutions-ஐ onboard செய்யும் SaaS scope வந்தால் Tech Provider/Embedded Signup மற்றும் applicable Advanced Access/App Review தனி workstream. [Direct developer மற்றும் partner permissions](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/overview)

**Number choice:** புதிய dedicated API number எளிய default. Existing Business App number தொடர வேண்டுமானால் supported provider வழியாக coexistence eligibility/cost/feature changes review செய்ய வேண்டும். Official coexistence flow Solution Partner/Tech Provider + Embedded Signup requirements கொண்டது; direct setup செய்தால் mobile app coexistence தானாக கிடைக்கும் என்று உறுதி தரக்கூடாது. Account delete/migrate செய்வது deployment step ஆக தானாக நடக்கக்கூடாது. [Meta coexistence](https://developers.facebook.com/documentation/business-messaging/whatsapp/embedded-signup/onboarding-business-app-users)

Proposed server-only configuration: `WHATSAPP_ENABLED`, `WHATSAPP_SEND_ENABLED`, `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_APP_SECRET`, `WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_MESSAGING_ACCOUNT_ID`, `WHATSAPP_BUSINESS_ID`, `WHATSAPP_GRAPH_VERSION`. API version implementation நேரத்தில் supported version-ஐ pin செய்ய வேண்டும். Secrets browser, preview response அல்லது logs-ல் வரக்கூடாது; `NEXT_PUBLIC_` prefix பயன்படுத்தக்கூடாது. Initial send flags off.

## 6 WhatsApp Center screens

Communications navigation-ல் **WhatsApp Center**; existing workshop/application pages-லும் contextual send action.

| Screen | தேவைப்படும் controls |
| --- | --- |
| Overview | Connection, quality/limit, queue backlog, failures, budget, opt-outs |
| Contacts | Contact match, consent scopes/evidence, language, suppression, import validation |
| Templates | Meta sync, name/language/category/status, preview, variable mapping, rejection reason |
| Campaigns | Audience filters, count, exclusions, preview, test, schedule, confirm, pause/cancel |
| Automations | Event-wise On/Off, form/workshop scope, timing, selected template |
| Inbox | Assigned staff, unread/reply state, service-window timer, template fallback, opt-out action |
| History | Queued/accepted/sent/delivered/read/failed/unknown, provider ID, safe error, cost estimate |
| Settings | Connection diagnostics, limits, quiet hours, support contact, send kill switch |

First release-ல் `admin` / `super_admin` மட்டும் campaign/send/settings access. Entrance staff/examiner-க்கு default deny; narrow role permissions பின்னர் explicit-ஆக சேர்க்கலாம். Inbox assignment shared number-ல் duplicate staff replies தவிர்க்க வேண்டும்.

### Bulk campaign flow

**Audience → exclusions → approved template → personalised preview → test → schedule/confirm → delivery report.**

- Filters: intake, district, form, application status, workshop booking/attendance, language. Marketing permission இல்லாதவர்கள், suppression, invalid/duplicate contacts, missing variables exclusions-ல் தெளிவாகக் காட்ட வேண்டும்.
- Imports max 2 MB / 2,000 rows; initial campaign max 500 selected recipients என்பது **app default**, Meta allowance அல்ல. Existing import parser-ஐ reuse செய்தாலும் consent columns/validation புதியவை.
- Confirm screen-ல் actual selected count, category, language, estimated cost, eligible/excluded counts, scheduled time காட்ட வேண்டும். Preview token/hash-ல் recipients, template revision, parameters, category மற்றும் expiry bind செய்ய வேண்டும்.
- Test sends authorized staff test number-க்கு synthetic sample data மட்டும். Test campaign progress-ஆக count ஆகக்கூடாது; அதன் cost தனியாகக் காட்ட வேண்டும்.
- Initial app defaults: marketing frequency cap 1 per recipient per 7 days; scheduled sends 08:00–18:00 `Asia/Colombo`. இவை product defaults; Meta limits என்று label செய்யக்கூடாது.
- Marketing disabled by default until setup complete; first release pilot-ல் enabled marketing campaign கட்டாயமாக verify செய்ய வேண்டும். Sending number rotate செய்து limits bypass செய்யும் வசதி இருக்கக்கூடாது.
- Stale template/category, consent change, cancelled booking அல்லது audience change வந்தால் dispatch skip/pause செய்து staff review தேவை. Unknown delivery-ஐ மீண்டும் bulk resend செய்யக்கூடாது.

## 7 Templates மற்றும் content

Initial template catalogue: `utic_registration_received_v1`, `utic_application_received_v1`, `utic_application_update_v1`, `utic_workshop_confirmed_v1`, `utic_workshop_reminder_v1`, `utic_workshop_changed_v1`, `utic_workshop_cancelled_v1`, `utic_application_followup_v1`, `utic_intake_announcement_v1`, `utic_workshop_invitation_v1`.

Approved names/languages/category-ஐ Meta-விலிருந்து sync செய்ய வேண்டும். Local edit செய்த text approved template ஆகாது. Template `paused`, `disabled`, rejected அல்லது category changed என்றால் associated jobs stop/review. First release-ல் templates Meta Manager-ல் create செய்து app-ல் sync/mapping செய்வது போதும்; in-app template authoring பின்னர் சேர்க்கலாம். [Meta template API](https://developers.facebook.com/docs/graph-api/reference/whats-app-business-hsm/)

**Workshop reminder draft — utility submission candidate:**

> வணக்கம் {{1}}, Unicom TIC-ல் நீங்கள் பதிவு செய்த {{2}} workshop {{3}} அன்று {{4}} மணிக்கு {{5}}-ல் நடைபெறும். Booking reference: {{6}}. விவரங்களுக்கு கீழே உள்ள இணைப்பைப் பயன்படுத்தவும்.

CTA: “View booking” → verified institution portal. Quick reply: “Stop updates”.

**New intake draft — marketing submission:**

> வணக்கம் {{1}}, Unicom TIC {{2}} intake-க்கான விண்ணப்பங்கள் திறக்கப்பட்டுள்ளன. Course விவரங்கள் மற்றும் eligibility-ஐ கீழே பார்க்கலாம். விண்ணப்ப இறுதி நாள்: {{3}}.

CTA: “View intake”. Quick reply: “Stop promotions”.

Meta submission-க்கு realistic non-personal sample values, approved language code மற்றும் allowed button/URL structure பயன்படுத்த வேண்டும். Tamil/Sinhala Unicode-க்கு SMS segment pricing apply செய்யக்கூடாது. Missing variable அல்லது unsupported language இருந்தால் send block; silent language replacement வேண்டாம்.

NIC, DOB, marks, interview scores, medical data, documents அல்லது private access tokens-ஐ message body/template parameters-ல் சேர்க்கக்கூடாது. Application/result update-க்கு generic notice + existing authenticated portal. `wa.me` link/phone identity candidate session-ஐ bypass செய்யக்கூடாது. Institution links மற்றும் short links access checks-ஐ preserve செய்ய வேண்டும்.

## 8 Backend மற்றும் storage design

Proposed flow:

```text
Form / booking / staff event → durable notification intent
                                      ↓
Consent + template + audience + budget checks → WhatsApp queue
                                      ↓
Protected worker → Meta Cloud API → Student
                                      ↓
Signed Meta webhook → durable events → delivery history / inbox / opt-out
```

**Authoritative storage:** admissions data தற்போதைய `platform_state`-ல் தொடரும். WhatsApp messages, receipts மற்றும் inbox activity-ஐ தனி indexed tables-ல் வைக்க வேண்டும்; ஒவ்வொரு delivery webhook-க்கும் முழு admissions JSON rewrite செய்யக்கூடாது.

| Proposed table | முக்கிய data / constraints |
| --- | --- |
| `whatsapp_contacts` | Internal ID, portfolio, nullable E.164 phone, nullable BSUID, language; identity uniqueness scoped correctly |
| `whatsapp_contact_links` | Contact ↔ existing student ID mapping, verified method/time; ambiguous match pending |
| `whatsapp_consent_events` | Scope, grant/revoke, source, timestamp, text/version; append-only evidence |
| `whatsapp_preferences` | Current consent/suppression projection; transactionally updated with consent events |
| `whatsapp_templates` | Messaging account + name + language unique; Meta ID/status/category/components/hash |
| `whatsapp_campaigns` | Audience snapshot, preview hash, actor, schedule, budget, paused/cancelled state |
| `whatsapp_jobs` | Event key, recipient, purpose, immutable payload/template revision, attempts, lease, due/expiry, budget reservation |
| `whatsapp_messages` | Inbound/outbound content, provider message ID, status timestamps, job link, staff actor |
| `whatsapp_webhook_events` | Durable event key, minimal encrypted payload where needed, processing/error state |
| `whatsapp_threads` | Contact + sender, last inbound timestamp, assigned staff, service-window state |
| `whatsapp_budget_reservations` | Atomic per-job allocation, local daily/monthly bucket, estimated/actual reconciliation |

New internal row IDs UUID; existing student IDs referenced as text until their canonical store is relational. Legacy tables-க்கு invalid FK உருவாக்கக்கூடாது. Dates `timestamptz`, money integer minor units or exact `numeric`, identities text; relational foreign keys new WhatsApp tables இடையே பயன்படுத்தலாம். Jobs-க்கு unique event/recipient/purpose key, provider messages-க்கு unique account/message ID, pending jobs-க்கு partial due-time index வேண்டும்.

**Atomic persistence:** existing compare-and-swap repository save-ஐ preserve செய்து, successful business-state commit + relevant consent event + WhatsApp job/intent insert ஒரே Postgres transaction-ல் செய்யும் server-only RPC variant சேர்க்க வேண்டும். Conflict என்றால் அனைத்தும் rollback/retry; provider network call transaction callback-க்குள் வரக்கூடாது. Database insert failure இருந்தும் booking committed, notification permanently lost என்ற split-write நிலை ஏற்கக்கூடாது. Local/test adapter இதே atomic/idempotent semantics-ஐ implement செய்ய வேண்டும். Additive migration + staging restore test அவசியம்.

**Access:** exposed schema tables-க்கு RLS; `PUBLIC`, `anon`, `authenticated` grants revoke; required backend operations மட்டும் grant. Current custom staff sessions காரணமாக blanket `auth.uid()` policy பொருந்தாது. Next.js role authorization + server-only service credential பயன்படுத்த வேண்டும்; service role RLS bypass செய்வதால் server checks கட்டாயம். Functions `SECURITY INVOKER`, fixed search path, explicit execute grants. [Supabase RLS](https://supabase.com/docs/guides/database/postgres/row-level-security)

**Current identity compatibility:** inbound payload-ல் phone missing ஆகலாம். `user_id` / `from_user_id` BSUID store செய்து portfolio scope-ல் resolve செய்ய வேண்டும்; username display label மட்டும். Unknown BSUID thread-ஐ unlinked support contact-ஆக வைத்திருக்க வேண்டும்; authenticated linking இல்லாமல் candidate records reveal செய்யக்கூடாது. Phone-change events identity/consent review பெற வேண்டும். [Meta BSUID guidance](https://developers.facebook.com/documentation/business-messaging/whatsapp/business-scoped-user-ids)

## 9 Webhook மற்றும் worker reliability

`/api/webhooks/whatsapp` GET-ல் `hub.mode`, verify token validate செய்து challenge return; POST-ல் **raw request bytes** மீது app secret HMAC-SHA256 calculate செய்து `X-Hub-Signature-256` constant-time compare செய்ய வேண்டும். Verified token மட்டும் POST authentication அல்ல. Configured account/sender allowlist, payload validation மற்றும் body limits apply செய்ய வேண்டும். Meta webhook retries/deduplication requirements-ஐ கருத்தில் கொள்ள வேண்டும். [Meta webhook endpoint](https://developers.facebook.com/documentation/business-messaging/whatsapp/webhooks/create-webhook-endpoint)

Webhook implementation:

- Valid event-ஐ durable-ஆக save செய்த பிறகே 200. Database unavailable என்றால் retryable failure; save செய்யாமல் acknowledge செய்யக்கூடாது.
- Whole payload-ன் entries/changes/messages/statuses அனைத்தையும் process செய்ய வேண்டும். Duplicate batch/event-க்கு side effects repeat ஆகக்கூடாது.
- Inbound message → last user activity + inbox; STOP event → suppression immediately. Ingested pending inbound control events இருக்கும் contact-க்கு sends hold செய்ய வேண்டும்; async opt-out backlog-ஐ worker கடந்து அனுப்பக்கூடாது.
- Status arrives before send response என்றாலும் provider ID correlation/reconciliation மூலம் match செய்ய வேண்டும். Late `sent` event ஏற்கனவே `delivered/read` ஆன status-ஐ downgrade செய்யக்கூடாது; raw events preserve செய்ய வேண்டும்.
- Accepted response, sent, delivered, read தனித்தனி நிலைகள். Read receipt வராததால் failure என்று சொல்லக்கூடாது.
- Message/template/account/quality updates subscriptions + periodic template/account reconciliation. Unknown valid event types save/ignore safely; application crash வேண்டாம்.

Worker implementation:

- Atomic claim/lease with `FOR UPDATE SKIP LOCKED`; expired lease-ல் already attempted send இருந்தால் `unknown`, unconditional resend அல்ல. Network calls DB transaction-க்கு வெளியே.
- ஒவ்வொரு send-க்கும் current consent/suppression, window, approved template/category, contact identity, booking/application status, expiry, campaign pause, global kill switch மற்றும் budget recheck.
- API acceptance + provider message ID save. Timeout/connection loss-ல் request accepted ஆனதா தெரியாவிட்டால் `unknown`; webhook correlation அல்லது staff reconciliation வரை automatic retry/fallback வேண்டாம். Local idempotency Meta-side exactly-once delivery guarantee அல்ல.
- Confirmed retryable rejection-க்கு bounded exponential backoff/jitter; provider instructions honor. Permanent recipient/template/auth errors pause/fail; marketing delivery limits-ஐ repeated retries மூலம் தாண்ட முயற்சிக்கக்கூடாது.
- Late workshop reminder event start-க்கு பிறகு expire; changed booking payload skip/rebuild under a new event revision. Queue downtime காரணமாக stale marketing campaign auto-catch-up blast வேண்டாம்.
- Shared scheduler-ல் WhatsApp work email idle fast-path-க்கு **முன்பு அல்லது தனி independent branch-ல்** run ஆக வேண்டும். Shared deadline/time allocation காரணமாக email/SMS/Sheets starvation வரக்கூடாது. Queue pressure வந்தால் தனி protected worker endpoint பிரிக்கலாம்.
- Existing minute scheduler operational status release-ல் verify செய்ய வேண்டும். Instant delivery அல்லது exact-minute schedule guarantee UI-ல் சொல்லக்கூடாது.

## 10 செலவு மற்றும் Meta limits

**Pricing update:** official developer pricing docs-ன்படி **1 October 2026** முதல் service messages-க்கு sender number ஒன்றிற்கு மாதம் முதல் **1,000 delivered service messages** free; அதன் பிறகு charges. Service window-க்குள் utility templates-க்கும் charges மீண்டும் பொருந்துகின்றன. Sri Lanka rate card தனி market-ஆக உள்ளது. Business marketing overview page-ல் பழைய free-message wording இன்னும் இருப்பதால், billing implementation-க்கு dated developer policy மற்றும் actual account rate card-ஐ பயன்படுத்த வேண்டும். [Meta pricing and October 2026 changes](https://developers.facebook.com/documentation/business-messaging/whatsapp/pricing)

Exact LKR estimate-க்கு billing currency, Sri Lanka category rates, recipient market, applicable tiers, taxes/FX மற்றும் partner fee தெரிந்திருக்க வேண்டும். Rate தெரியாவிட்டால் ₹/Rs 0 என்று காட்டாமல் “rate not configured” என்று campaign launch block செய்ய வேண்டும். கல்வி நிறுவனம் என்பதால் nonprofit exemption தானாக apply ஆகும் என்று assume செய்யக்கூடாது.

**Planning example மட்டும்:** 500 students × 4 utility messages = 2,000 utility deliveries; 1,000 marketing deliveries; 1,500 service replies. One sender, no special free-entry exemption/tier adjustment என்று எடுத்தால் estimate:

`2,000 × utility_rate + 1,000 × marketing_rate + 500 × service_rate + infrastructure/provider/tax costs`

App budget reservation queue time-ல் atomic-ஆக செய்ய வேண்டும்; Meta category/pricing metadata + billing reports மூலம் actual usage reconcile செய்ய வேண்டும். Unknown sends-க்கு reservation retain. Daily/monthly caps app estimates; provider invoice hard cap guarantee அல்ல. Local scheduling day `Asia/Colombo`; Meta billing reset account timezone-ஐ follow செய்ய வேண்டும்.

Messaging limit rolling 24-hour unique recipients மற்றும் **business portfolio** அளவில் shared ஆகும்; app campaign size அதற்குச் சமம் அல்ல. Actual limit/quality dashboard/API-ல் sync செய்ய வேண்டும். Deprecated `messaging_limit_tier` field பயன்படுத்தாமல் current `whatsapp_business_manager_messaging_limit` integration verify செய்ய வேண்டும். Throughput, per-recipient limits மற்றும் marketing eligibility தனியாக handle செய்ய வேண்டும். [Meta messaging limits](https://developers.facebook.com/documentation/business-messaging/whatsapp/messaging-limits)

Email/SMS fallback event-specific ஆக இருக்க வேண்டும். Known WhatsApp failure/expiry பிறகு permitted fallback ஒருமுறை மட்டும்; unknown acceptance அல்லது read receipt இல்லாததற்காக fallback வேண்டாம். Existing email sends தொடர வேண்டுமா, WhatsApp preferred ஆகுமா என்பதை automation settings-ல் தெளிவாகக் காட்ட வேண்டும். Existing behavior-ஐ silent-ஆக மாற்றக்கூடாது.

## 11 Implementation work packages

கீழே உள்ள அனைத்தும் **ஒரே first release**-ன் வேலைப்பகுதிகள். Development order மட்டும் வேறு; marketing அடுத்த release-க்கு தள்ளப்படவில்லை.

| வேலைப்பகுதி | Deliverable | Exit criteria |
| --- | --- | --- |
| A Setup மற்றும் consent | Sender decision, Meta test assets, privacy/consent UI, legacy import rules | Test account works; legacy contacts remain ineligible without evidence |
| B Storage மற்றும் provider | Atomic persistence, relational queue, Meta client, signed webhook | Restart/replay-safe sends and receipts |
| C Templates மற்றும் manual send | Catalogue sync, preview/test/confirm, eligibility gates | Approved utility + marketing template tested |
| D Lifecycle automation | Registration/application/workshop events, scheduling, cancellation | Current recipients only; stale jobs skipped |
| E Marketing campaigns | Filters/import, consent evidence, schedules, caps, pause, reports | Consented bulk campaign completes with correct exclusions |
| F Staff inbox | Incoming messages, assignment, window-aware reply, opt-outs, BSUID | Staff can reply and STOP blocks pending sends |
| G Validation மற்றும் rollout | Automated tests, browser checks, pilot, monitoring, recovery guide | Utility + marketing + reply/opt-out pilot all pass |

ஒரு engineer-க்கான ஆரம்ப planning estimate **15–22 working days**, existing code integration மற்றும் QA உட்பட; Meta/provider verification/template review waiting time இதில் சேர்க்கப்படவில்லை. Actual number/coexistence choice மற்றும் language count-க்கு பிறகு estimate refine செய்ய வேண்டும்.

### Proposed code locations

| File அல்லது folder | Change |
| --- | --- |
| `src/lib/whatsapp/` | Provider, identity, consent, policy, templates, campaigns, queue, webhook, budgets |
| `src/app/api/webhooks/whatsapp/route.ts` | Public signed GET/POST endpoint |
| `src/app/api/admin/whatsapp/` | Settings, contacts, templates, previews, campaigns, inbox, history APIs |
| `src/app/admin/whatsapp/` | WhatsApp Center screens |
| `src/components/admin-navigation.tsx` | Communications entry |
| `src/components/form-builder/` | Optional consent fields and configuration |
| `src/lib/validations/` | Consent payload, recipient identity and campaign validation |
| `src/lib/admissions/service.ts` | Registration/application event hooks and consent evidence |
| `src/lib/workshops/notifications.ts` | WhatsApp event integration using current booking rules |
| `src/lib/jobs/scheduled-queue.ts` | Independent bounded WhatsApp processing |
| `src/lib/data/repository.ts` | Atomic commit adapter and local/test parity |
| `supabase/migrations/` | Additive tables/indexes/RPC/grants; create migration using installed CLI workflow |
| `tests/unit/`, `tests/integration/` | Policy, webhook, queue, campaign, permission and regression coverage |

Installed Next.js `node_modules/next/dist/docs/01-app/01-getting-started/15-route-handlers.md` conventions அடிப்படையில் App Router route handlers பயன்படுத்த வேண்டும். Migration உருவாக்கும் முன் current CLI help/docs மற்றும் staging schema நிலையை verify செய்ய வேண்டும்.

## 12 Release acceptance மற்றும் operations

First release complete ஆக கீழே உள்ளவை pass ஆக வேண்டும்:

1. Consent absent/revoked → proactive automation/manual/campaign send blocked; registration still succeeds. User-initiated service support reply recurring marketing consent உருவாக்காது.
2. Utility consent மட்டும் உள்ள contact marketing campaign-ல் excluded; imported consent evidence traceable.
3. Last inbound 23h59m / 24h01m boundary சரியாக enforce; queue delay-ல் window expired ஆனால் free-text send blocked.
4. Signature tamper/wrong account rejected; valid repeated/batched/out-of-order webhooks deterministic.
5. Concurrent form retries produce one intended job; database crash/worker crash/ambiguous send duplicate blast ஏற்படுத்தாது.
6. STOP arrival + queued campaign race, unsubscribe while scheduled, number correction மற்றும் phone-less BSUID tested.
7. Cancelled/moved workshop, completed application, closed form மற்றும் changed template jobs revalidated.
8. Two concurrent campaign sends budget/recipient limits overshoot செய்யாமல் reserve; actual acceptance/delivery/read distinctions correct.
9. Entrypoint RBAC, CSRF/origin protection where applicable, RLS grants, log masking மற்றும் signed webhook bypass boundaries tested.
10. Email/SMS/Sheets existing tests pass; WhatsApp work email-idle condition-லும் runs. Candidate portal access controls intact.
11. Admin mobile/desktop browser review: previews, consent, inbox window, pause/cancel, error recovery மற்றும் Tamil text readable.
12. Controlled pilot: authorized test contacts → small explicitly consented cohort; utility notification, marketing campaign, student reply, STOP மற்றும் known-failure handling verify. Marketing enabled and tested before first release sign-off.

Implementation checks: `npm run typecheck`, focused WhatsApp tests, existing notification/form/booking regression suite, `npm run build`, staging database grants/transaction tests மற்றும் protected worker health check. இந்த planning-only change-க்காக production sends அல்லது schema changes தேவையில்லை.

**Operations defaults:** message body/event payload retention 90 days என ஆரம்ப proposal; institution retention/privacy requirements-க்கு ஏற்ப configure செய்ய வேண்டும். Consent/audit evidence தனி documented retention; opt-out suppression re-import ஆனாலும் தொடர வேண்டும். Sensitive inbound attachments முதல் release-ல் auto-download செய்யக்கூடாது; staff-க்கு secure portal upload route வழங்க வேண்டும். User deletion requests, exports, staff access removal, token rotation மற்றும் incident response owner assign செய்ய வேண்டும்.

**Monitoring:** oldest queued job, unknown sends, webhook persistence failures, invalid signature spikes, template/account restrictions, opt-outs, budget consumption மற்றும் last successful worker timestamp. Missing delivery/read receipts-ஐ user engagement proof-ஆக மாற்றக்கூடாது.

**Rollback:** send kill switch off → new dispatch/automation stop; inbound webhooks, STOP processing, delivery reconciliation தொடர வேண்டும். Pending campaigns pause; history/consent preserve. Additive schema-ஐ emergency-ல் drop செய்யக்கூடாது. Email/SMS continuity existing preferences/policies-க்கு உட்பட்டு இருக்க வேண்டும்.

Setup தொடங்குவதற்கு தேவையான business inputs: dedicated number அல்லது coexistence choice, Meta portfolio ownership, existing contact consent evidence, expected monthly audience/message volume, spending cap, launch languages, support staff மற்றும் published privacy/support URLs. இவை first configuration-ல் நிரப்ப வேண்டியவை; இந்த plan-ன் இரு messaging scopes-மும் first release-ல் தொடரும்.

## 13 தற்போது உள்ள receive-only foundation

Admin-only WhatsApp Center incoming messages மற்றும் delivery status events-ஐ காட்டுகிறது. Webhook GET verify token-ஐ validate செய்கிறது; POST raw body signature, Messaging account ID மற்றும் business phone number ID சரிபார்த்து event-ஐ durable-ஆக save செய்த பின்பே acknowledge செய்கிறது. STOP commands மற்றும் BSUID-only inbound identities-க்கு ஆரம்ப handling உள்ளது. Configure செய்ய வேண்டிய server-side variable பெயர்கள் `.env.example`-ல் உள்ளன.

இது இன்னும் first release அல்ல. Inbox-ல் reply/send action இல்லை; registration மற்றும் custom forms consent capture செய்யவில்லை; approval/template sync, queue, campaigns, automation, budgets மற்றும் relational storage கட்டப்படவில்லை. தற்போதைய webhook events `platform_state` snapshot-ல் உள்ளன; production event volume-க்கு முன் Section 8-ல் உள்ள தனி indexed storage, retention மற்றும் migration validation தேவை. Webhook `messages` field தவிர வேறு subscription events-ஐ இப்போது reject செய்கிறது. Meta account connection அல்லது live delivery test செய்யப்படவில்லை.
