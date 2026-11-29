import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { landingContent } from '../landing-content';
import { PaperSurveyForm } from './paper-survey-form';

const paperFontStyle = {
  fontFamily: 'Montserrat, ui-sans-serif, system-ui, -apple-system, Segoe UI, sans-serif',
};

function PaperLabel({ children }: { children: ReactNode }) {
  return (
    <p className="text-xs font-medium uppercase tracking-[0.14em] text-[#666666]">{children}</p>
  );
}

function PaperButton({
  href,
  children,
  variant = 'primary',
}: {
  href: string;
  children: ReactNode;
  variant?: 'primary' | 'secondary';
}) {
  const className =
    variant === 'primary'
      ? 'inline-flex min-h-12 items-center justify-center rounded-md bg-[#222222] px-5 py-3 text-sm font-medium text-[#FCFCF9] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FCFCF9] active:scale-[0.98]'
      : 'inline-flex min-h-12 items-center justify-center rounded-md border border-[#DEDECB] bg-transparent px-5 py-3 text-sm font-medium text-[#222222] transition hover:-translate-y-0.5 hover:bg-[#F5F5F2] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FCFCF9] active:scale-[0.98]';

  return (
    <a className={className} href={href}>
      {children}
    </a>
  );
}

function Figure({
  src,
  alt,
  caption,
  priority = false,
  wide = false,
}: {
  src: string;
  alt: string;
  caption: string;
  priority?: boolean;
  wide?: boolean;
}) {
  return (
    <figure className="m-0">
      <div className="overflow-hidden rounded-md border border-[#DEDECB] bg-white p-2">
        <div className="flex h-9 items-center justify-between border-b border-[#DEDECB] px-2">
          <div className="flex items-center gap-1.5" aria-hidden="true">
            <span className="h-2.5 w-2.5 rounded-full bg-[#C1C1C0]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#C1C1C0]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#C1C1C0]" />
          </div>
          <span className="text-xs font-medium text-[#666666]">ViewMark product reference</span>
        </div>
        <div
          className={`relative mt-2 overflow-hidden rounded-sm bg-[#0A0B0E] ${wide ? 'aspect-[1.79/1]' : 'aspect-[2.13/1]'}`}
        >
          <Image
            alt={alt}
            className="object-contain"
            fill
            priority={priority}
            sizes="(min-width: 1024px) 50vw, 100vw"
            src={src}
          />
        </div>
      </div>
      <figcaption className="mt-3 border-l border-[#DEDECB] pl-3 text-xs leading-5 text-[#666666]">
        {caption}
      </figcaption>
    </figure>
  );
}

function Section({
  id,
  label,
  title,
  children,
}: {
  id?: string;
  label: string;
  title: string;
  children: ReactNode;
}) {
  return (
    <section className="scroll-mt-28 border-t border-[#DEDECB] py-16 sm:py-20" id={id}>
      <div className="mb-10 max-w-3xl">
        <PaperLabel>{label}</PaperLabel>
        <h2 className="mt-4 text-3xl font-medium leading-[1.18] tracking-[-0.02em] text-[#222222] sm:text-4xl">
          {title}
        </h2>
      </div>
      {children}
    </section>
  );
}

function NumberedList({ items }: { items: Array<{ title: string; body: string }> }) {
  return (
    <div className="divide-y divide-[#DEDECB] border-y border-[#DEDECB]">
      {items.map((item, index) => (
        <article className="grid gap-4 py-7 md:grid-cols-[96px_1fr]" key={item.title}>
          <p className="font-mono text-sm text-[#909090]">{String(index + 1).padStart(2, '0')}</p>
          <div>
            <h3 className="text-xl font-medium leading-8 text-[#222222]">{item.title}</h3>
            <p className="mt-3 max-w-3xl text-base leading-8 text-[#424242]">{item.body}</p>
          </div>
        </article>
      ))}
    </div>
  );
}

function CapabilitiesTable() {
  return (
    <div className="overflow-hidden rounded-md border border-[#DEDECB] bg-white">
      <div className="hidden grid-cols-[1fr_1.4fr_1.2fr] border-b border-[#DEDECB] bg-[#F5F5F2] text-xs font-medium uppercase tracking-[0.08em] text-[#666666] md:grid">
        <div className="p-4">Capability</div>
        <div className="border-l border-[#DEDECB] p-4">What it means</div>
        <div className="border-l border-[#DEDECB] p-4">Why it matters</div>
      </div>
      <div className="divide-y divide-[#DEDECB]">
        {landingContent.features.map((feature) => (
          <article
            className="grid gap-4 p-4 md:grid-cols-[1fr_1.4fr_1.2fr] md:gap-0 md:p-0"
            key={feature.title}
          >
            <div className="md:p-4">
              <p className="text-sm font-medium text-[#222222]">{feature.title}</p>
              <p className="mt-2 inline-flex rounded-sm border border-[#DEDECB] bg-[#F5F5F2] px-2 py-1 text-xs text-[#666666]">
                {feature.tag}
              </p>
            </div>
            <div className="text-sm leading-6 text-[#424242] md:border-l md:border-[#DEDECB] md:p-4">
              <span className="mb-1 block text-xs font-medium uppercase tracking-[0.08em] text-[#909090] md:hidden">
                What it means
              </span>
              {feature.body}
            </div>
            <div className="text-sm leading-6 text-[#424242] md:border-l md:border-[#DEDECB] md:p-4">
              <span className="mb-1 block text-xs font-medium uppercase tracking-[0.08em] text-[#909090] md:hidden">
                Why it matters
              </span>
              {feature.why}
            </div>
          </article>
        ))}
      </div>
    </div>
  );
}

function ComparisonSection() {
  return (
    <div className="grid gap-4 lg:grid-cols-4">
      {landingContent.comparisons.map((comparison) => {
        const isViewMark = comparison.title === 'ViewMark concept';
        const rows = comparison.potentialAdvantages
          ? [{ label: 'Potential advantages', items: comparison.potentialAdvantages }]
          : [
              { label: 'Pros', items: comparison.pros ?? [] },
              { label: 'Limitations', items: comparison.limitations ?? [] },
            ];

        return (
          <article
            className={`rounded-md border p-5 ${
              isViewMark ? 'border-[#81ADEC] bg-[#F4F8FF]' : 'border-[#DEDECB] bg-white'
            }`}
            key={comparison.title}
          >
            <h3 className="text-lg font-medium leading-7 text-[#222222]">{comparison.title}</h3>
            <div className="mt-6 space-y-5">
              {rows.map((row) => (
                <div key={row.label}>
                  <p className="text-xs font-medium uppercase tracking-[0.08em] text-[#666666]">
                    {row.label}
                  </p>
                  <ul className="mt-3 space-y-2">
                    {row.items.map((item) => (
                      <li className="flex gap-2 text-sm leading-6 text-[#424242]" key={item}>
                        <span className="mt-2.5 h-1 w-1 shrink-0 rounded-full bg-[#5D8CD7]" />
                        <span>{item}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </article>
        );
      })}
    </div>
  );
}

export function PaperLanding() {
  return (
    <main className="min-h-screen bg-[#EFEFE4] text-[#222222]" style={paperFontStyle}>
      <div
        className="pointer-events-none fixed inset-0 opacity-[0.055]"
        style={{
          backgroundImage:
            'linear-gradient(90deg, #222222 0, transparent 1px), linear-gradient(#222222 0, transparent 1px)',
          backgroundSize: '28px 28px',
        }}
      />
      <div className="relative mx-auto max-w-[1180px] bg-[#FCFCF9] px-5 sm:px-8 lg:px-12">
        <header className="sticky top-0 z-20 border-b border-[#DEDECB] bg-[#FCFCF9]/92 py-4 backdrop-blur">
          <nav
            className="flex items-center justify-between gap-4"
            aria-label="Paper landing navigation"
          >
            <Link className="text-base font-medium tracking-[-0.01em] text-[#222222]" href="/">
              {landingContent.wordmark}
            </Link>
            <div className="hidden items-center gap-7 text-sm font-medium text-[#666666] md:flex">
              <span className="text-[#909090]">Product research</span>
              <a
                className="transition hover:text-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC]"
                href="#problem"
              >
                Problem
              </a>
              <a
                className="transition hover:text-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC]"
                href="#workflow"
              >
                Workflow
              </a>
              <a
                className="transition hover:text-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC]"
                href="#capabilities"
              >
                Capabilities
              </a>
              <a
                className="transition hover:text-[#222222] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC]"
                href="#survey"
              >
                Survey
              </a>
            </div>
            <a
              className="inline-flex min-h-10 items-center justify-center rounded-md bg-[#222222] px-4 py-2 text-sm font-medium text-[#FCFCF9] transition hover:bg-black focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#81ADEC] focus-visible:ring-offset-2 focus-visible:ring-offset-[#FCFCF9]"
              href="#survey"
            >
              Take the 3-minute survey
            </a>
          </nav>
        </header>

        <section className="grid gap-12 py-16 sm:py-20 lg:grid-cols-[0.95fr_1.05fr] lg:items-center lg:py-24">
          <div>
            <PaperLabel>{landingContent.stageBadge}</PaperLabel>
            <h1 className="mt-5 max-w-3xl text-4xl font-medium leading-[1.08] tracking-[-0.035em] text-[#222222] sm:text-5xl xl:text-6xl">
              {landingContent.hero.headline}
            </h1>
            <p className="mt-7 max-w-2xl text-lg leading-8 text-[#424242]">
              {landingContent.hero.subheadline}
            </p>
            <div className="mt-9 flex flex-col gap-3 sm:flex-row">
              <PaperButton href="#survey">{landingContent.hero.primaryCta}</PaperButton>
              <PaperButton href="#concept" variant="secondary">
                Read the concept
              </PaperButton>
            </div>
          </div>
          <Figure
            alt="ViewMark browser-based 3D viewer preview"
            caption="Figure 01 — ViewMark browser-based 3D viewer preview."
            priority
            src="/validation/viewmark-viewer-preview.png"
          />
        </section>

        <section className="border-y border-[#DEDECB] py-8">
          <div className="grid gap-5 md:grid-cols-[220px_1fr] md:items-start">
            <PaperLabel>Research framing</PaperLabel>
            <p className="max-w-4xl text-xl font-medium leading-9 text-[#222222]">
              {landingContent.transparencyNote}
            </p>
          </div>
        </section>

        <section className="py-16 sm:py-20">
          <div className="mb-10 max-w-3xl">
            <PaperLabel>Audience</PaperLabel>
            <h2 className="mt-4 text-3xl font-medium leading-[1.18] tracking-[-0.02em] text-[#222222] sm:text-4xl">
              Who this research is for.
            </h2>
          </div>
          <div className="grid gap-8 md:grid-cols-3">
            {landingContent.audience.map((card) => (
              <article className="border-t border-[#DEDECB] pt-5" key={card.title}>
                <h3 className="text-lg font-medium leading-7 text-[#222222]">{card.title}</h3>
                <p className="mt-3 text-base leading-7 text-[#424242]">{card.body}</p>
              </article>
            ))}
          </div>
        </section>

        <Section
          id="problem"
          label="Problem"
          title="3D projects are still difficult to prepare for client review."
        >
          <NumberedList items={landingContent.painPoints} />
        </Section>

        <section className="scroll-mt-28 border-t border-[#DEDECB] py-16 sm:py-20" id="concept">
          <div className="grid gap-12 lg:grid-cols-[0.8fr_1.2fr] lg:items-start">
            <div>
              <PaperLabel>Concept preview</PaperLabel>
              <h2 className="mt-4 text-3xl font-medium leading-[1.18] tracking-[-0.02em] text-[#222222] sm:text-4xl">
                {landingContent.conceptPreview.headline}
              </h2>
              <p className="mt-6 text-base leading-8 text-[#424242]">
                {landingContent.conceptPreview.body}
              </p>
              <div className="mt-8 grid gap-3 sm:grid-cols-2">
                {landingContent.conceptPreview.callouts.map((callout) => (
                  <div
                    className="rounded-md border border-[#DEDECB] bg-white px-3 py-2 text-sm text-[#424242]"
                    key={callout}
                  >
                    {callout}
                  </div>
                ))}
              </div>
            </div>
            <Figure
              alt="ViewMark project dashboard preview"
              caption="Figure 02 — Project dashboard preview showing review context around uploaded 3D scenes."
              src="/validation/viewmark-dashboard-preview.png"
              wide
            />
          </div>
        </section>

        <Section
          id="workflow"
          label="Workflow"
          title="A simple path from production file to client review."
        >
          <NumberedList items={landingContent.workflow} />
        </Section>

        <Section
          id="capabilities"
          label="Capabilities"
          title="Capabilities we are validating with 3D professionals."
        >
          <CapabilitiesTable />
        </Section>

        <Section id="comparison" label="Comparison" title={landingContent.comparisonIntro}>
          <ComparisonSection />
        </Section>

        <section className="scroll-mt-28 border-t border-[#DEDECB] py-16 sm:py-20" id="survey">
          <div className="grid gap-12 lg:grid-cols-[0.72fr_1.28fr] lg:items-start">
            <div>
              <PaperLabel>Validation survey</PaperLabel>
              <h2 className="mt-4 text-3xl font-medium leading-[1.18] tracking-[-0.02em] text-[#222222] sm:text-4xl">
                Help us validate the workflow.
              </h2>
              <p className="mt-6 text-base leading-8 text-[#424242]">
                {landingContent.surveyMotivation}
              </p>
              <ul className="mt-8 space-y-3 border-t border-[#DEDECB] pt-6">
                {landingContent.surveyReasons.map((reason) => (
                  <li className="flex gap-3 text-sm leading-6 text-[#424242]" key={reason}>
                    <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#5D8CD7]" />
                    <span>{reason}</span>
                  </li>
                ))}
              </ul>
            </div>
            <div className="rounded-md border border-[#DEDECB] bg-white p-5 sm:p-7">
              <PaperSurveyForm />
            </div>
          </div>
        </section>

        <footer className="border-t border-[#DEDECB] py-8 text-sm text-[#666666]">
          <div className="flex flex-col justify-between gap-3 sm:flex-row">
            <p className="font-medium text-[#222222]">ViewMark</p>
            <p>ViewMark — concept validation for browser-based 3D review workflows.</p>
          </div>
        </footer>
      </div>
    </main>
  );
}
