import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = {
  title: "Privacy Policy | Unicom TIC",
  description: "How Unicom TIC handles information collected through the UTICX admissions platform and WhatsApp communications.",
};

export default function PrivacyPolicyPage() {
  return (
    <main className="min-h-screen bg-slate-50 px-4 py-10 text-slate-700 sm:px-6 sm:py-16">
      <article className="mx-auto max-w-3xl rounded-2xl border border-slate-200 bg-white p-6 shadow-sm sm:p-10">
        <p className="text-sm font-semibold uppercase tracking-wider text-blue-700">Unicom TIC PVT LTD</p>
        <h1 className="mt-2 text-3xl font-bold tracking-tight text-slate-900 sm:text-4xl">Privacy Policy</h1>
        <p className="mt-3 text-sm text-slate-500">Last updated: 11 December 2026</p>
        <div className="mt-8 space-y-8 text-sm leading-7 sm:text-base">
          <section>
            <h2 className="text-lg font-bold text-slate-900">About this policy</h2>
            <p className="mt-2">This policy explains how Unicom TIC PVT LTD handles personal information through the UTICX admissions platform and our WhatsApp communications. Contact us at <a className="font-semibold text-blue-700 underline" href="mailto:unicomtic2026@gmail.com">unicomtic2026@gmail.com</a> or <a className="font-semibold text-blue-700 underline" href="tel:+94740030977">+94 74 003 0977</a> with privacy questions or requests.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Information we handle</h2>
            <p className="mt-2">Depending on the service you use, we may receive your name, contact details, identification and address, education and application details, workshop participation, form responses and documents you submit. We may also receive information about your use of the platform and communications with us.</p>
            <p className="mt-2">When you contact our WhatsApp business number, we may receive your phone number or WhatsApp identifier, profile name, message contents, message identifiers and timestamps, and delivery information. Information collected depends on the message or service you use.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">How we use information</h2>
            <p className="mt-2">We use this information to manage registrations, applications, workshops and admissions; respond to enquiries; provide relevant confirmations and updates; administer and secure the platform; and maintain operational records. Where we offer optional WhatsApp updates or promotions, we seek the appropriate opt-in and respect requests to stop them.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Service providers and sharing</h2>
            <p className="mt-2">Authorised Unicom TIC staff may access information needed for their work. We use service providers to operate the platform, including Meta for WhatsApp, Vercel for hosting, Supabase for data storage and Google services for email, files or spreadsheets where configured. These providers process information in connection with the services they provide and under their own applicable terms and privacy notices. Information may be processed outside Sri Lanka where a provider operates infrastructure elsewhere.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Storage and security</h2>
            <p className="mt-2">We use access controls and other technical measures intended to protect information, including checks on incoming WhatsApp webhook requests. No system can guarantee absolute security. We have not yet set a fixed deletion schedule for all records. If you would like to know more about a particular record or request its deletion, please contact us.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Your choices and requests</h2>
            <p className="mt-2">You can ask us about the information we hold about you, request a correction or deletion, or ask us to stop optional communications by contacting us using the details above. You can also reply STOP to a WhatsApp message to request that updates and marketing messages stop. We may need to verify your identity and consider applicable legal or operational requirements before completing a request.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Cookies and service data</h2>
            <p className="mt-2">The platform uses session information to support sign-in and security. Hosting and connected service providers may also process technical information as part of operating their services.</p>
          </section>
          <section>
            <h2 className="text-lg font-bold text-slate-900">Changes to this policy</h2>
            <p className="mt-2">We may update this policy as our services or practices change. The date at the top shows when this page was last updated.</p>
          </section>
        </div>
        <div className="mt-10 border-t border-slate-200 pt-6 text-sm"><Link className="font-semibold text-blue-700 underline" href="/login">Back to UTICX</Link></div>
      </article>
    </main>
  );
}
