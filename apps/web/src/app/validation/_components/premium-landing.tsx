import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { landingContent } from '../landing-content';
import { PremiumReveal } from './premium-reveal';
import { PremiumSurveyForm } from './premium-survey-form';

function Container({ children, className = '' }: { children: ReactNode; className?: string }) {
  return <div className={`mx-auto max-w-[1200px] px-6 ${className}`}>{children}</div>;
}

function Eyebrow({ children }: { children: ReactNode }) {
  return (
    <p className="mb-4 text-sm font-medium uppercase tracking-[0.24em] text-[#6E6E73]">
      {children}
    </p>
  );
}

function PrimaryButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex min-h-12 items-center justify-center rounded-2xl border border-transparent bg-[#1D1D1F] px-6 py-3 text-base font-medium text-white shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_rgba(255,255,255,0.2)_0_6px_0_-5px,rgba(0,0,0,0.18)_0_4px_10px_-5px] transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#5856D6]/20"
      href={href}
    >
      {children}
    </a>
  );
}

function SecondaryButton({ href, children }: { href: string; children: ReactNode }) {
  return (
    <a
      className="inline-flex min-h-12 items-center justify-center rounded-2xl border border-[#D2D2D7] bg-white px-6 py-3 text-base font-medium text-[#1D1D1F] shadow-[0_1px_2px_rgba(0,0,0,0.04),inset_rgba(255,255,255,0.2)_0_6px_0_-5px,rgba(0,0,0,0.08)_0_4px_10px_-5px] transition hover:-translate-y-0.5 hover:bg-[#F5F5F7] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#D2D2D7]/60"
      href={href}
    >
      {children}
    </a>
  );
}

function ProductScreenshotFrame({
  src,
  alt,
  label,
  variant = 'viewer',
  priority = false,
}: {
  src: string;
  alt: string;
  label: string;
  variant?: 'viewer' | 'dashboard';
  priority?: boolean;
}) {
  return (
    <div
      className={`mx-auto w-full overflow-hidden rounded-[32px] border border-[#D2D2D7] bg-[#F5F5F7] p-2 shadow-[0_28px_56px_-16px_rgba(0,0,0,0.2)] ${
        variant === 'viewer' ? 'max-w-[1040px]' : 'max-w-[980px]'
      }`}
    >
      <div className="overflow-hidden rounded-[24px] border border-[#D2D2D7] bg-[#1D1D1F]">
        <div className="flex h-12 items-center justify-between border-b border-white/10 bg-[#1D1D1F] px-4">
          <div className="flex items-center gap-2">
            <span className="h-3 w-3 rounded-full bg-[#FF5F57]" />
            <span className="h-3 w-3 rounded-full bg-[#FFBD2E]" />
            <span className="h-3 w-3 rounded-full bg-[#28C840]" />
          </div>
          <span className="rounded-full border border-white/10 bg-white/[0.06] px-3 py-1.5 text-xs font-medium text-white/72">
            {label}
          </span>
        </div>
        <div
          className={`relative bg-[#05070B] ${variant === 'viewer' ? 'aspect-[16/7.4]' : 'aspect-[16/9]'}`}
        >
          <Image
            alt={alt}
            className="object-contain"
            fill
            priority={priority}
            sizes={
              variant === 'viewer'
                ? '(min-width: 1024px) 1000px, 100vw'
                : '(min-width: 1024px) 940px, 100vw'
            }
            src={src}
          />
        </div>
      </div>
    </div>
  );
}

function SectionHeader({
  eyebrow,
  title,
  body,
  align = 'left',
}: {
  eyebrow: string;
  title: string;
  body?: string;
  align?: 'left' | 'center';
}) {
  return (
    <div className={align === 'center' ? 'mx-auto mb-16 max-w-3xl text-center' : 'mb-16 max-w-3xl'}>
      <Eyebrow>{eyebrow}</Eyebrow>
      <h2 className="text-4xl font-semibold leading-[1.07] tracking-[-0.02em] text-[#1D1D1F] md:text-5xl">
        {title}
      </h2>
      {body ? <p className="mt-4 text-lg leading-[1.6] text-[#6E6E73]">{body}</p> : null}
    </div>
  );
}

export function PremiumLanding() {
  return (
    <main className="min-h-screen bg-white text-[#1D1D1F]">
      <header className="sticky top-0 z-30 border-b border-[#D2D2D7]/70 bg-white/82 backdrop-blur-xl">
        <Container>
          <nav
            className="flex h-16 items-center justify-between gap-4"
            aria-label="Primary navigation"
          >
            <Link className="text-base font-semibold tracking-tight text-[#1D1D1F]" href="/">
              {landingContent.wordmark}
            </Link>
            <div className="hidden items-center gap-8 text-sm font-medium text-[#6E6E73] md:flex">
              <a className="transition hover:text-[#1D1D1F]" href="#problem">
                Problem
              </a>
              <a className="transition hover:text-[#1D1D1F]" href="#workflow">
                Workflow
              </a>
              <a className="transition hover:text-[#1D1D1F]" href="#capabilities">
                Capabilities
              </a>
              <a className="transition hover:text-[#1D1D1F]" href="#survey">
                Survey
              </a>
            </div>
            <a
              className="inline-flex min-h-10 items-center justify-center rounded-2xl bg-[#1D1D1F] px-4 py-2 text-sm font-medium text-white transition hover:-translate-y-0.5 hover:bg-black focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#5856D6]/20"
              href="#survey"
            >
              Take the 3-minute survey
            </a>
          </nav>
        </Container>
      </header>

      <section className="overflow-hidden bg-[linear-gradient(180deg,#FFFFFF_0%,#F5F5F7_100%)] pb-20 pt-24 md:pb-28 md:pt-32">
        <Container>
          <PremiumReveal className="mx-auto max-w-4xl text-center">
            <p className="mb-5 text-sm font-medium uppercase tracking-[0.24em] text-[#6E6E73]">
              {landingContent.stageBadge}
            </p>
            <h1 className="text-[44px] font-semibold leading-[1.05] tracking-[-0.04em] text-[#1D1D1F] md:text-[64px] lg:text-[80px]">
              {landingContent.hero.headline}
            </h1>
            <p className="mx-auto mt-8 max-w-3xl text-lg leading-[1.6] text-[#6E6E73]">
              {landingContent.hero.subheadline}
            </p>
            <div className="mt-10 flex flex-col items-center justify-center gap-3 sm:flex-row">
              <PrimaryButton href="#survey">{landingContent.hero.primaryCta}</PrimaryButton>
              <SecondaryButton href="#concept">{landingContent.hero.secondaryCta}</SecondaryButton>
            </div>
          </PremiumReveal>

          <PremiumReveal className="mt-16" delay={120}>
            <ProductScreenshotFrame
              alt="ViewMark browser-based 3D viewer preview"
              label="Actual project viewer"
              priority
              src="/validation/viewmark-viewer-preview.png"
            />
          </PremiumReveal>
        </Container>
      </section>

      <section className="bg-white py-24 md:py-[120px]">
        <Container>
          <PremiumReveal className="grid gap-10 border-y border-[#D2D2D7] py-12 md:grid-cols-3 md:gap-0 md:divide-x md:divide-[#D2D2D7]">
            {landingContent.audience.map((audience) => (
              <div className="md:px-10 first:md:pl-0 last:md:pr-0" key={audience.title}>
                <p className="text-sm font-medium uppercase tracking-[0.2em] text-[#86868B]">
                  Audience
                </p>
                <h2 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                  {audience.title}
                </h2>
                <p className="mt-3 text-base leading-[1.6] text-[#6E6E73]">{audience.body}</p>
              </div>
            ))}
          </PremiumReveal>
        </Container>
      </section>

      <section className="bg-[#F5F5F7] py-24 md:py-[120px]" id="problem">
        <Container>
          <PremiumReveal>
            <SectionHeader
              eyebrow="Problem"
              title="3D projects are still difficult to prepare for client review."
            />
          </PremiumReveal>
          <div className="grid gap-8 lg:grid-cols-3">
            {landingContent.painPoints.map((point, index) => (
              <PremiumReveal
                className="rounded-[32px] border border-[#D2D2D7] bg-white p-8 shadow-[0_1px_2px_rgba(0,0,0,0.04)]"
                delay={index * 80}
                key={point.title}
              >
                <p className="font-mono text-sm font-semibold text-[#5856D6]">
                  {String(index + 1).padStart(2, '0')}
                </p>
                <h3 className="mt-8 text-2xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                  {point.title}
                </h3>
                <p className="mt-4 text-base leading-[1.6] text-[#6E6E73]">{point.body}</p>
              </PremiumReveal>
            ))}
          </div>
        </Container>
      </section>

      <section className="bg-white py-24 md:py-[120px]" id="concept">
        <Container>
          <div className="grid items-center gap-14 lg:grid-cols-[0.82fr_1.18fr]">
            <PremiumReveal>
              <Eyebrow>Product preview</Eyebrow>
              <h2 className="text-4xl font-semibold leading-[1.07] tracking-[-0.02em] text-[#1D1D1F] md:text-5xl">
                {landingContent.conceptPreview.headline}
              </h2>
              <p className="mt-5 text-lg leading-[1.6] text-[#6E6E73]">
                {landingContent.conceptPreview.body}
              </p>
              <div className="mt-10 grid gap-3 sm:grid-cols-2">
                {landingContent.conceptPreview.callouts.map((callout) => (
                  <div
                    className="rounded-2xl border border-[#D2D2D7] bg-[#F5F5F7] px-4 py-3 text-sm font-medium text-[#1D1D1F]"
                    key={callout}
                  >
                    {callout}
                  </div>
                ))}
              </div>
            </PremiumReveal>
            <PremiumReveal delay={120}>
              <ProductScreenshotFrame
                alt="ViewMark project dashboard preview"
                label="Project dashboard preview"
                src="/validation/viewmark-dashboard-preview.png"
                variant="dashboard"
              />
            </PremiumReveal>
          </div>
        </Container>
      </section>

      <section className="bg-[#F5F5F7] py-24 md:py-[120px]" id="workflow">
        <Container>
          <PremiumReveal>
            <SectionHeader
              align="center"
              body="The workflow is intentionally simple: prepare the file, process it away from the client device, then keep review and discussion close to the scene."
              eyebrow="Workflow"
              title="From upload to client review in five steps."
            />
          </PremiumReveal>
          <div className="grid gap-5 md:grid-cols-5">
            {landingContent.workflow.map((step, index) => (
              <PremiumReveal className="relative" delay={index * 70} key={step.title}>
                {index < landingContent.workflow.length - 1 ? (
                  <div className="hidden md:absolute md:left-12 md:right-[-20px] md:top-6 md:block md:h-px md:bg-[#D2D2D7]" />
                ) : null}
                <div className="relative rounded-[32px] border border-[#D2D2D7] bg-white p-6 shadow-[0_1px_2px_rgba(0,0,0,0.04)] md:min-h-[250px]">
                  <div className="flex h-12 w-12 items-center justify-center rounded-full bg-[#1D1D1F] font-mono text-sm font-semibold text-white">
                    {String(index + 1).padStart(2, '0')}
                  </div>
                  <h3 className="mt-8 text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                    {step.title}
                  </h3>
                  <p className="mt-3 text-sm leading-[1.6] text-[#6E6E73]">{step.body}</p>
                </div>
              </PremiumReveal>
            ))}
          </div>
        </Container>
      </section>

      <section className="bg-white py-24 md:py-[120px]" id="capabilities">
        <Container>
          <PremiumReveal>
            <SectionHeader
              body="This is a research-stage capability set, not a claim that every item is fully production available today."
              eyebrow="Capabilities"
              title="Capabilities we are validating with 3D professionals."
            />
          </PremiumReveal>
          <div className="grid gap-x-10 gap-y-12 md:grid-cols-2 lg:grid-cols-3">
            {landingContent.features.map((feature, index) => (
              <PremiumReveal
                className="border-t border-[#D2D2D7] pt-6"
                delay={index * 45}
                key={feature.title}
              >
                <p className="text-sm font-medium text-[#5856D6]">{feature.tag}</p>
                <h3 className="mt-4 text-2xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                  {feature.title}
                </h3>
                <p className="mt-3 text-base leading-[1.6] text-[#6E6E73]">{feature.body}</p>
                <p className="mt-4 text-sm font-medium leading-[1.5] text-[#1D1D1F]">
                  {feature.why}
                </p>
              </PremiumReveal>
            ))}
          </div>
        </Container>
      </section>

      <section className="bg-[#F5F5F7] py-24 md:py-[120px]" id="advantages">
        <Container>
          <PremiumReveal>
            <SectionHeader eyebrow="Comparison" title={landingContent.comparisonIntro} />
          </PremiumReveal>
          <div className="grid gap-5 lg:grid-cols-4">
            {landingContent.comparisons.map((comparison, index) => {
              const isViewMark = comparison.title === 'ViewMark concept';

              return (
                <PremiumReveal
                  className={`rounded-[32px] border p-7 shadow-[0_1px_2px_rgba(0,0,0,0.04)] ${
                    isViewMark
                      ? 'border-[#1D1D1F] bg-[#1D1D1F] text-white'
                      : 'border-[#D2D2D7] bg-white'
                  }`}
                  delay={index * 70}
                  key={comparison.title}
                >
                  <p
                    className={`font-mono text-sm font-semibold ${isViewMark ? 'text-white/55' : 'text-[#5856D6]'}`}
                  >
                    {String(index + 1).padStart(2, '0')}
                  </p>
                  <h3
                    className={`mt-8 text-2xl font-semibold tracking-[-0.02em] ${isViewMark ? 'text-white' : 'text-[#1D1D1F]'}`}
                  >
                    {comparison.title}
                  </h3>
                  {'pros' in comparison && comparison.pros ? (
                    <div className="mt-6">
                      <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#86868B]">
                        Pros
                      </p>
                      <ul className="mt-4 space-y-3">
                        {comparison.pros.map((item) => (
                          <li className="flex gap-3 text-sm leading-6 text-[#6E6E73]" key={item}>
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#86868B]" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {'limitations' in comparison && comparison.limitations ? (
                    <div className="mt-6">
                      <p className="text-xs font-medium uppercase tracking-[0.18em] text-[#86868B]">
                        Limitations
                      </p>
                      <ul className="mt-4 space-y-3">
                        {comparison.limitations.map((item) => (
                          <li className="flex gap-3 text-sm leading-6 text-[#6E6E73]" key={item}>
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#5856D6]" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                  {'potentialAdvantages' in comparison && comparison.potentialAdvantages ? (
                    <div className="mt-6">
                      <p className="text-xs font-medium uppercase tracking-[0.18em] text-white/55">
                        Potential advantages
                      </p>
                      <ul className="mt-4 space-y-3">
                        {comparison.potentialAdvantages.map((item) => (
                          <li className="flex gap-3 text-sm leading-6 text-white/76" key={item}>
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-white" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </PremiumReveal>
              );
            })}
          </div>
        </Container>
      </section>

      <section className="bg-white py-24 md:py-[120px]" id="survey">
        <Container>
          <div className="grid gap-12 lg:grid-cols-[0.82fr_1.18fr]">
            <PremiumReveal>
              <div className="sticky top-28">
                <Eyebrow>Validation survey</Eyebrow>
                <h2 className="text-4xl font-semibold leading-[1.07] tracking-[-0.02em] text-[#1D1D1F] md:text-5xl">
                  Help us validate the workflow.
                </h2>
                <p className="mt-5 text-lg leading-[1.6] text-[#6E6E73]">
                  {landingContent.surveyMotivation}
                </p>
                <div className="mt-10 rounded-[32px] border border-[#D2D2D7] bg-[#F5F5F7] p-6">
                  <h3 className="text-xl font-semibold tracking-[-0.02em] text-[#1D1D1F]">
                    Research-stage transparency
                  </h3>
                  <p className="mt-3 text-sm leading-[1.6] text-[#6E6E73]">
                    {landingContent.transparencyNote}
                  </p>
                  <ul className="mt-5 space-y-3">
                    {landingContent.surveyReasons.map((reason) => (
                      <li className="flex gap-3 text-sm leading-6 text-[#1D1D1F]" key={reason}>
                        <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#5856D6]" />
                        <span>{reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              </div>
            </PremiumReveal>
            <PremiumReveal
              className="rounded-[32px] border border-[#D2D2D7] bg-white p-6 shadow-[0_20px_32px_-8px_rgba(0,0,0,0.1),0_8px_16px_-6px_rgba(0,0,0,0.06)] md:p-10"
              delay={120}
            >
              <PremiumSurveyForm />
            </PremiumReveal>
          </div>
        </Container>
      </section>

      <footer className="border-t border-[#D2D2D7] bg-[#F5F5F7] py-10">
        <Container className="flex flex-col justify-between gap-3 text-sm text-[#6E6E73] sm:flex-row">
          <p className="font-semibold text-[#1D1D1F]">ViewMark</p>
          <p>ViewMark - concept validation for browser-based 3D review workflows.</p>
        </Container>
      </footer>
    </main>
  );
}
