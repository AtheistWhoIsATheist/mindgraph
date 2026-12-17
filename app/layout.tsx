import type { Metadata } from 'next';
import { Fraunces, Plus_Jakarta_Sans, IBM_Plex_Mono } from 'next/font/google';
import { ThemeProvider } from '@/components/ThemeProvider';
import { THEME_BOOT_SCRIPT } from '@/lib/theme';
import { ActionFeedbackProvider } from '@/lib/ui/action-feedback';
import 'katex/dist/katex.min.css';
import './globals.css';

const fraunces = Fraunces({
  subsets: ['latin'],
  weight: ['400', '600'],
  variable: '--font-serif',
  display: 'swap',
});

const plusJakarta = Plus_Jakarta_Sans({
  subsets: ['latin'],
  weight: ['400', '600'],
  variable: '--font-sans',
  display: 'swap',
});

const ibmPlexMono = IBM_Plex_Mono({
  subsets: ['latin'],
  weight: ['400', '500'],
  variable: '--font-mono',
  display: 'swap',
});

export const metadata: Metadata = {
  title: 'MINDGRAPH — Philosophical Knowledge Graph & Dialectical Synthesis Workstation',
  description:
    'Evidence-anchored philosophical knowledge graph workstation combining immutable vault storage, Unicode NFC span verification, closed Schema 2.0.0 assertions, structural analytics, and dialectical synthesis.',
  openGraph: {
    title: 'MINDGRAPH — Philosophical Knowledge Graph & Dialectical Synthesis Workstation',
    description:
      'Evidence-anchored philosophical knowledge graph workstation combining immutable vault storage, Unicode NFC span verification, closed Schema 2.0.0 assertions, structural analytics, and dialectical synthesis.',
    type: 'website',
  },
  twitter: {
    card: 'summary_large_image',
    title: 'MINDGRAPH — Philosophical Knowledge Graph & Dialectical Synthesis Workstation',
    description:
      'Evidence-anchored philosophical knowledge graph workstation combining immutable vault storage, Unicode NFC span verification, closed Schema 2.0.0 assertions, structural analytics, and dialectical synthesis.',
  },
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html
      lang="en"
      className={`${fraunces.variable} ${plusJakarta.variable} ${ibmPlexMono.variable}`}
      suppressHydrationWarning
    >
      <head>
        <script
          id="nihiltheos-theme-boot"
          dangerouslySetInnerHTML={{ __html: THEME_BOOT_SCRIPT }}
        />
      </head>
      <body
        className="bg-canvas text-ink-primary antialiased selection:bg-accent/20"
        suppressHydrationWarning
      >
        <ThemeProvider>
          <ActionFeedbackProvider>{children}</ActionFeedbackProvider>
        </ThemeProvider>
      </body>
    </html>
  );
}
