// ============================================================
// Admin → Android app: QR code and install steps
// ============================================================
// Server page (the admin layout already requires an admin). The QR encodes the
// newest GitHub Release page of the app repository; it holds no personal data.
// ============================================================
import type { Metadata } from "next";
import QRCode from "qrcode";
import { ExternalLink, ShieldCheck } from "lucide-react";
import { latestReleaseUrl, resolveAppRepoUrl } from "@/lib/app/install";

export const metadata: Metadata = { title: "Android app — Admin Portal" };

const STEPS = [
  "Open the link or scan the QR code on your Android phone.",
  "On the release page, download the file ending in .apk.",
  "Open the downloaded file. If Android asks, allow your browser (or Files app) to install apps from this source.",
  "Install, open SBG Admin and sign in with your admin or media account.",
  "Later updates: the app shows a banner when a newer version is out. Download it the same way and install over the old one.",
];

export default async function AndroidAppPage() {
  const repoUrl = resolveAppRepoUrl(process.env.NEXT_PUBLIC_ANDROID_APP_REPO_URL);
  const releaseUrl = latestReleaseUrl(repoUrl);
  const qr = await QRCode.toDataURL(releaseUrl, { width: 320, margin: 2, errorCorrectionLevel: "M" });

  return (
    <div className="pb-12">
      <main className="mx-auto max-w-5xl space-y-8">
        <header className="max-w-2xl">
          <p className="ad-eyebrow">Admin</p>
          <h1 className="mt-1 font-lt-display text-3xl font-semibold tracking-[-0.035em] text-sbg-ink">Android app</h1>
          <p className="mt-2 text-sm leading-relaxed text-sbg-ink-2">
            Run the admin panel from your phone. Same accounts, same permissions as this website.
          </p>
        </header>

        <section aria-labelledby="get-heading" className="ad-card ad-card-tint-lilac grid gap-6 rounded-[28px] p-5 sm:grid-cols-[auto_1fr] sm:p-6">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={qr} alt={`QR code for ${releaseUrl}`} width={192} height={192} className="h-48 w-48 rounded-2xl bg-white p-2" />
          <div className="min-w-0 space-y-3">
            <h2 id="get-heading" className="font-lt-display text-lg font-semibold tracking-[-0.03em] text-sbg-ink">
              Get the app
            </h2>
            <p className="text-sm text-sbg-ink-2">Scan with your phone camera, or open the latest release directly.</p>
            <a href={releaseUrl} target="_blank" rel="noopener noreferrer" className="ad-btn ad-btn-primary inline-flex items-center gap-2">
              Open latest release
              <ExternalLink className="h-4 w-4" aria-hidden="true" />
            </a>
            <p className="break-all text-xs text-sbg-ink-3">{releaseUrl}</p>
          </div>
        </section>

        <section aria-labelledby="steps-heading" className="space-y-3">
          <h2 id="steps-heading" className="font-lt-display text-lg font-semibold tracking-[-0.03em] text-sbg-ink">
            Install steps
          </h2>
          <ol className="ad-card list-decimal space-y-2 rounded-[28px] py-5 pl-9 pr-6 text-sm text-sbg-ink-2">
            {STEPS.map((s) => (
              <li key={s}>{s}</li>
            ))}
          </ol>
        </section>

        <p className="flex items-start gap-2 text-xs text-sbg-ink-2">
          <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
          Only install the app from this link. Anyone can open the release page, but the app works only for signed-in admins and media members.
        </p>
      </main>
    </div>
  );
}
