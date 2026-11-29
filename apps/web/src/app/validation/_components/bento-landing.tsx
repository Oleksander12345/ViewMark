import Image from 'next/image';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { landingContent } from '../landing-content';
import { AnimatedBentoCard } from './animated-bento-card';
import { ValidationSurveyForm } from './validation-survey-form';

function SectionKicker({
  children,
  tone = 'blue',
}: {
  children: ReactNode;
  tone?: 'blue' | 'peach';
}) {
  return (
    <p
      className={`mb-3 text-xs font-bold uppercase tracking-[0.18em] ${
        tone === 'peach' ? 'text-[#9A4D24]' : 'text-[#355C7D]'
      }`}
    >
      {children}
    </p>
  );
}

function Pill({ children, className = '' }: { children: ReactNode; className?: string }) {
  return (
    <span
      className={`inline-flex items-center rounded-full border border-[#111827]/10 bg-white/70 px-3 py-1.5 text-xs font-semibold text-[#111827]/80 ${className}`}
    >
      {children}
    </span>
  );
}

function ProductImageFrame({
  src,
  alt,
  label,
  compact = false,
  priority = false,
}: {
  src: string;
  alt: string;
  label: string;
  compact?: boolean;
  priority?: boolean;
}) {
  const frameMaxWidth = compact ? 'max-w-[820px]' : 'max-w-[720px]';

  return (
    <div
      className={`relative flex items-center justify-center overflow-hidden rounded-[28px] border border-[#111827]/10 bg-[#111827] shadow-[inset_0_1px_0_rgba(255,255,255,0.08),0_24px_80px_rgba(17,24,39,0.24)] ${
        compact ? 'min-h-[420px] p-3 sm:p-4' : 'min-h-[420px] p-2.5 sm:p-4 lg:min-h-[500px]'
      }`}
    >
      <div className="absolute inset-0 opacity-55 [background-image:linear-gradient(rgba(255,245,230,0.05)_1px,transparent_1px),linear-gradient(90deg,rgba(255,245,230,0.05)_1px,transparent_1px)] [background-size:42px_42px]" />
      <div className="absolute -right-20 -top-24 h-72 w-72 rounded-full bg-[#FAD4C0]/20 blur-3xl" />
      <div className="absolute -bottom-28 left-10 h-72 w-72 rounded-full bg-[#80A1C1]/25 blur-3xl" />

      <div
        className={`relative flex aspect-[16/9] w-full ${frameMaxWidth} flex-col overflow-hidden rounded-[22px] border border-white/12 bg-[#0f1724]/95 shadow-[0_18px_54px_rgba(0,0,0,0.32)]`}
      >
        <div className="flex h-11 shrink-0 items-center justify-between border-b border-white/10 bg-white/[0.045] px-3.5 sm:px-4">
          <div className="flex items-center gap-2">
            <span className="h-2.5 w-2.5 rounded-full bg-[#FF7A7A]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#F4BF63]" />
            <span className="h-2.5 w-2.5 rounded-full bg-[#59D9A6]" />
          </div>
          <span className="rounded-full border border-white/15 bg-white/[0.06] px-3 py-1.5 text-[11px] font-semibold text-white/78 sm:text-xs">
            {label}
          </span>
        </div>
        <div className="relative flex-1 bg-[#070b12]">
          <Image
            alt={alt}
            className="object-contain"
            fill
            priority={priority}
            sizes={compact ? '(min-width: 1024px) 58vw, 100vw' : '(min-width: 1024px) 50vw, 100vw'}
            src={src}
          />
        </div>
      </div>
    </div>
  );
}

function MiniWorkflowVisual() {
  return (
    <div className="relative mt-8 space-y-3">
      <div className="absolute bottom-5 left-[17px] top-5 w-px bg-gradient-to-b from-[#FAD4C0]/40 via-white/[0.15] to-[#80A1C1]/30" />
      {landingContent.workflow.map((step, index) => (
        <div className="relative flex gap-3" key={step.title}>
          <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-full border border-[#9A4D24]/30 bg-[#FAD4C0]/20 font-mono text-xs font-bold text-[#6C3B1F] shadow-[0_0_0_4px_rgba(255,245,230,0.82)]">
            {String(index + 1).padStart(2, '0')}
          </span>
          <div className="min-w-0 rounded-2xl border border-white/[0.12] bg-white/[0.07] px-3 py-2.5 shadow-[inset_0_1px_0_rgba(255,255,255,0.06)]">
            <p className="text-sm font-semibold text-[#111827]">{step.title}</p>
            <p className="mt-1 text-xs leading-5 text-[#111827]/70">{step.body}</p>
          </div>
        </div>
      ))}
    </div>
  );
}

function ListBlock({ title, items }: { title: string; items: string[] }) {
  return (
    <div>
      <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#355C7D]">{title}</p>
      <ul className="mt-3 space-y-2">
        {items.map((item) => (
          <li className="flex gap-2 text-sm leading-6 text-[#111827]/80" key={item}>
            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#80A1C1]" />
            <span>{item}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

export function BentoLanding() {
  return (
    <main className="min-h-screen bg-[#FFF5E6] text-[#111827]">
      <div className="pointer-events-none fixed inset-0 bg-[radial-gradient(circle_at_12%_12%,rgba(250,212,192,0.55),transparent_30%),radial-gradient(circle_at_86%_16%,rgba(128,161,193,0.23),transparent_28%),linear-gradient(180deg,#FFF8EE_0%,#FFF5E6_44%,#FCEBD8_100%)]" />

      <div className="relative mx-auto max-w-[1240px] px-4 py-4 sm:px-6 sm:py-5 lg:px-8">
        <header className="sticky top-3 z-20 mb-6 rounded-[28px] border border-[#111827]/10 bg-[#FFF5E6]/90 px-4 py-3 shadow-[0_16px_40px_rgba(66,42,24,0.08)] backdrop-blur md:rounded-full md:px-5">
          <nav className="flex items-center justify-between gap-3" aria-label="Primary navigation">
            <Link className="text-lg font-bold tracking-tight text-[#111827]" href="/">
              {landingContent.wordmark}
            </Link>
            <div className="hidden items-center gap-5 text-sm font-medium text-[#111827]/75 md:flex">
              {landingContent.navItems.map((item) => (
                <a
                  className="rounded-full px-2 py-1 transition hover:bg-white/70 hover:text-[#111827] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#80A1C1]/30"
                  href={item.href}
                  key={item.href}
                >
                  {item.label}
                </a>
              ))}
            </div>
            <a
              className="inline-flex min-h-10 items-center justify-center rounded-full bg-[#111827] px-4 py-2 text-xs font-semibold text-[#FFF5E6] transition hover:-translate-y-0.5 hover:bg-[#243044] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#80A1C1]/40 sm:text-sm"
              href="#survey"
            >
              Take the 3-minute survey
            </a>
          </nav>
        </header>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-6 lg:grid-cols-12 lg:gap-6">
          <AnimatedBentoCard className="vm-hero-card flex min-h-[500px] flex-col justify-between bg-[#FFF9F0]/90 md:col-span-6 lg:col-span-6">
            <div>
              <span className="inline-flex rounded-full border border-[#F9A474]/40 bg-[#FAD4C0]/50 px-3 py-1 text-xs font-bold uppercase tracking-[0.16em] text-[#6C3B1F]">
                {landingContent.stageBadge}
              </span>
              <h1 className="mt-8 max-w-3xl text-4xl font-bold leading-[1.04] tracking-[-0.03em] text-[#111827] sm:text-5xl lg:text-6xl">
                {landingContent.hero.headline}
              </h1>
              <p className="mt-6 max-w-2xl text-lg leading-8 text-[#111827]/70">
                {landingContent.hero.subheadline}
              </p>
            </div>
            <div className="mt-10 flex flex-col gap-3 sm:flex-row">
              <a
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-transparent bg-[linear-gradient(135deg,#F9A474_0%,#F7B38E_55%,#FCD2B7_100%)] px-6 py-3 text-sm font-semibold text-[#1A120D] shadow-[0_2px_10px_rgba(0,0,0,0.12),inset_rgba(255,255,255,0.65)_0_6px_0_-5px,rgba(249,164,116,0.42)_0_10px_24px_-12px] transition hover:-translate-y-0.5 hover:shadow-[0_8px_22px_rgba(249,164,116,0.28)] focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#F9A474]/40"
                href="#survey"
              >
                {landingContent.hero.primaryCta}
              </a>
              <a
                className="inline-flex min-h-12 items-center justify-center rounded-full border border-[#111827]/10 bg-white/60 px-6 py-3 text-sm font-semibold text-[#111827] transition hover:-translate-y-0.5 hover:bg-white focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#80A1C1]/30"
                href="#concept"
              >
                {landingContent.hero.secondaryCta}
              </a>
            </div>
          </AnimatedBentoCard>

          <AnimatedBentoCard
            className="vm-hero-card bg-[#111827] p-2 md:col-span-6 lg:col-span-6"
            delay={80}
          >
            <ProductImageFrame
              alt="Actual ViewMark browser-based 3D viewer showing a loaded project scene"
              label="Actual project viewer"
              priority
              src="/validation/viewmark-viewer-preview.png"
            />
          </AnimatedBentoCard>

          {landingContent.audience.map((card, index) => (
            <AnimatedBentoCard
              className="min-h-[190px] md:col-span-2 lg:col-span-3"
              delay={80 + index * 40}
              key={card.title}
            >
              <Pill>Audience</Pill>
              <h2 className="mt-5 text-2xl font-semibold tracking-[-0.02em]">{card.title}</h2>
              <p className="mt-3 text-sm leading-6 text-[#111827]/70">{card.body}</p>
            </AnimatedBentoCard>
          ))}

          <AnimatedBentoCard
            className="min-h-[190px] bg-[#FAD4C0]/60 md:col-span-6 lg:col-span-3"
            delay={220}
          >
            <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#6C3B1F]">
              {landingContent.researchFocus.label}
            </p>
            <p className="mt-5 text-3xl font-bold tracking-[-0.03em] text-[#111827]">
              {landingContent.researchFocus.value}
            </p>
            <p className="mt-4 text-sm leading-6 text-[#111827]/70">
              No fake launch claims, pricing, or production promises. This page validates whether
              the workflow is needed.
            </p>
          </AnimatedBentoCard>
        </div>

        <section className="scroll-mt-28 py-16 sm:py-20 lg:py-24" id="problem">
          <div className="mb-8 max-w-2xl">
            <SectionKicker>Problem</SectionKicker>
            <h2 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
              3D projects are still difficult to prepare for client review.
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3 lg:gap-6">
            {landingContent.painPoints.map((point, index) => (
              <AnimatedBentoCard className="min-h-[250px]" delay={index * 50} key={point.title}>
                <div className="mb-7 flex h-12 w-12 items-center justify-center rounded-[18px] border border-[#111827]/10 bg-[#80A1C1]/20">
                  <span className="h-2.5 w-2.5 rounded-full bg-[#80A1C1]" />
                </div>
                <h3 className="text-2xl font-semibold tracking-[-0.02em]">{point.title}</h3>
                <p className="mt-4 text-base leading-7 text-[#111827]/70">{point.body}</p>
              </AnimatedBentoCard>
            ))}
          </div>
        </section>

        <section className="scroll-mt-28 py-4 sm:py-8" id="concept">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
            <AnimatedBentoCard className="bg-[#FFF9F0]/90 lg:col-span-5">
              <SectionKicker>Product interface preview</SectionKicker>
              <h2 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
                {landingContent.conceptPreview.headline}
              </h2>
              <p className="mt-5 text-base leading-7 text-[#111827]/70">
                {landingContent.conceptPreview.body}
              </p>
              <div className="mt-7 grid grid-cols-2 gap-3">
                {landingContent.conceptPreview.callouts.map((item) => (
                  <div
                    className="rounded-2xl border border-[#111827]/10 bg-white/70 p-3 text-sm font-semibold text-[#111827]/80"
                    key={item}
                  >
                    {item}
                  </div>
                ))}
              </div>
            </AnimatedBentoCard>
            <AnimatedBentoCard className="bg-[#111827] p-2 lg:col-span-7" delay={80}>
              <ProductImageFrame
                alt="ViewMark project dashboard showing project list, statuses, and selected project details"
                compact
                label="Project dashboard preview"
                src="/validation/viewmark-dashboard-preview.png"
              />
            </AnimatedBentoCard>
          </div>
        </section>

        <section className="scroll-mt-28 py-16 sm:py-20" id="workflow">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
            <AnimatedBentoCard className="bg-[#111827] text-[#111827] lg:col-span-4">
              <SectionKicker tone="peach">Workflow concept</SectionKicker>
              <h2 className="text-3xl font-bold tracking-[-0.03em] text-[#111827] sm:text-4xl">
                The path from 3D file to browser review.
              </h2>
              <p className="mt-5 text-base leading-7 text-[#111827]/70">
                We are validating whether one workflow can connect production files, server-side
                conversion, client review, and discussion in scene context.
              </p>
              <MiniWorkflowVisual />
            </AnimatedBentoCard>
            <div className="grid grid-cols-1 gap-4 md:grid-cols-6 lg:col-span-8">
              {landingContent.workflow.map((step, index) => (
                <AnimatedBentoCard
                  className={`min-h-[220px] ${index === 4 ? 'md:col-span-4 md:col-start-2' : 'md:col-span-3'}`}
                  delay={index * 50}
                  key={step.title}
                >
                  <p className="font-mono text-sm font-bold text-[#80A1C1]">
                    {String(index + 1).padStart(2, '0')}
                  </p>
                  <h3 className="mt-8 text-2xl font-semibold tracking-[-0.02em]">{step.title}</h3>
                  <p className="mt-4 text-sm leading-6 text-[#111827]/70">{step.body}</p>
                </AnimatedBentoCard>
              ))}
            </div>
          </div>
        </section>

        <section className="py-4 sm:py-8">
          <div className="mb-8 flex flex-col justify-between gap-4 md:flex-row md:items-end">
            <div className="max-w-2xl">
              <SectionKicker>Capability preview</SectionKicker>
              <h2 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
                Capabilities we are validating with 3D professionals.
              </h2>
            </div>
            <p className="max-w-sm text-sm leading-6 text-[#111827]/70">
              This is concept validation, not a claim that every capability is production-ready.
            </p>
          </div>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-6 lg:grid-cols-12 lg:gap-6">
            {landingContent.features.map((feature, index) => (
              <AnimatedBentoCard
                className={
                  index === 0 || index === 5
                    ? 'min-h-[270px] md:col-span-6 lg:col-span-4'
                    : 'min-h-[230px] md:col-span-3 lg:col-span-4'
                }
                delay={index * 35}
                key={feature.title}
              >
                <div className="mb-5 flex items-start justify-between gap-4">
                  <div className="flex h-12 w-12 items-center justify-center rounded-[18px] bg-[#FAD4C0]/75 shadow-[inset_0_1px_0_rgba(255,255,255,0.65)]">
                    <span className="relative h-5 w-5 rounded-[7px] border border-[#111827]/25 bg-white/50">
                      <span className="absolute -right-1 -top-1 h-2.5 w-2.5 rounded-full bg-[#80A1C1]" />
                    </span>
                  </div>
                  <span className="rounded-full border border-[#80A1C1]/25 bg-[#80A1C1]/[0.15] px-2.5 py-1 text-xs font-bold text-[#355C7D]">
                    {feature.tag}
                  </span>
                </div>
                <h3 className="text-xl font-semibold tracking-[-0.02em]">{feature.title}</h3>
                <p className="mt-3 text-sm leading-6 text-[#111827]/75">{feature.body}</p>
                <div className="mt-5 rounded-2xl border border-[#111827]/10 bg-white/[0.65] p-3">
                  <p className="text-xs font-bold uppercase tracking-[0.12em] text-[#6C3B1F]">
                    Why it matters
                  </p>
                  <p className="mt-1 text-sm leading-6 text-[#111827]/80">{feature.why}</p>
                </div>
              </AnimatedBentoCard>
            ))}
          </div>
        </section>

        <section className="scroll-mt-28 py-16 sm:py-20" id="advantages">
          <AnimatedBentoCard className="bg-[#FFF9F0]/90">
            <div className="grid grid-cols-1 gap-8 lg:grid-cols-12">
              <div className="lg:col-span-4">
                <SectionKicker>ViewMark advantages</SectionKicker>
                <h2 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
                  {landingContent.advantagesIntro.headline}
                </h2>
                <p className="mt-5 text-base leading-7 text-[#111827]/70">
                  {landingContent.advantagesIntro.body}
                </p>
              </div>
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 lg:col-span-8">
                {landingContent.advantages.map((advantage, index) => (
                  <div
                    className="rounded-[24px] border border-[#111827]/10 bg-white/60 p-5 shadow-[inset_0_1px_0_rgba(255,255,255,0.7)]"
                    key={advantage.title}
                  >
                    <p className="font-mono text-xs font-bold text-[#355C7D]">
                      {String(index + 1).padStart(2, '0')}
                    </p>
                    <h3 className="mt-5 text-xl font-semibold tracking-[-0.02em]">
                      {advantage.title}
                    </h3>
                    <p className="mt-3 text-sm leading-6 text-[#111827]/75">{advantage.body}</p>
                    <p className="mt-5 rounded-2xl border border-[#F9A474]/30 bg-[#FAD4C0]/50 px-3 py-2 text-xs font-bold text-[#6C3B1F]">
                      {advantage.highlight}
                    </p>
                  </div>
                ))}
              </div>
            </div>
          </AnimatedBentoCard>
        </section>

        <section className="scroll-mt-28 py-4 sm:py-8" id="comparison">
          <div className="mb-8 max-w-3xl">
            <SectionKicker>Comparison</SectionKicker>
            <h2 className="text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
              {landingContent.comparisonIntro}
            </h2>
          </div>
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-4 lg:gap-6">
            {landingContent.comparisons.map((comparison, index) => {
              const isViewMark = comparison.title === 'ViewMark concept';

              return (
                <AnimatedBentoCard
                  className={`min-h-[360px] ${isViewMark ? 'border-[#F9A474]/60 bg-[#FFF9F0]/95 shadow-[0_24px_80px_rgba(249,164,116,0.18)]' : 'bg-[#FFF9F0]/90'}`}
                  delay={index * 50}
                  key={comparison.title}
                >
                  <p className="font-mono text-xs font-bold text-[#80A1C1]">
                    {String(index + 1).padStart(2, '0')}
                  </p>
                  <h3 className="mt-5 text-2xl font-semibold tracking-[-0.02em]">
                    {comparison.title}
                  </h3>
                  {comparison.pros ? <ListBlock items={comparison.pros} title="Pros" /> : null}
                  {comparison.limitations ? (
                    <div className="mt-6">
                      <ListBlock items={comparison.limitations} title="Limitations" />
                    </div>
                  ) : null}
                  {comparison.potentialAdvantages ? (
                    <div className="mt-6">
                      <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#9A4D24]">
                        Potential advantages
                      </p>
                      <ul className="mt-3 space-y-2">
                        {comparison.potentialAdvantages.map((item) => (
                          <li className="flex gap-2 text-sm leading-6 text-[#111827]/80" key={item}>
                            <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#9A4D24]" />
                            <span>{item}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                  ) : null}
                </AnimatedBentoCard>
              );
            })}
          </div>
        </section>

        <section className="scroll-mt-28 py-16 sm:py-20 lg:py-24" id="survey">
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-12 lg:gap-6">
            <AnimatedBentoCard className="bg-[#FFF9F0]/90 lg:col-span-8">
              <SectionKicker>Validation survey</SectionKicker>
              <h2 className="max-w-2xl text-3xl font-bold tracking-[-0.03em] sm:text-4xl">
                Help us validate the workflow for 3D files, browser viewing, and client review.
              </h2>
              <p className="mt-4 max-w-2xl text-base leading-7 text-[#111827]/70">
                {landingContent.surveyMotivation}
              </p>
              <ValidationSurveyForm />
            </AnimatedBentoCard>
            <div className="grid gap-4 lg:col-span-4">
              <AnimatedBentoCard className="bg-[#80A1C1]/20">
                <Pill className="bg-white/70">Validation stage</Pill>
                <h3 className="mt-5 text-2xl font-semibold tracking-[-0.02em]">Transparency</h3>
                <p className="mt-3 text-base font-medium leading-7 text-[#111827]/80">
                  {landingContent.transparencyNote}
                </p>
              </AnimatedBentoCard>
              <AnimatedBentoCard className="bg-[#FAD4C0]/45 text-[#111827]">
                <p className="text-xs font-bold uppercase tracking-[0.16em] text-[#9A4D24]">
                  Survey motivation
                </p>
                <h3 className="mt-5 text-2xl font-semibold tracking-[-0.02em]">Why answer?</h3>
                <p className="mt-4 text-sm leading-6 text-[#111827]/75">
                  We want to understand whether 3D teams truly need a tool that combines file
                  processing, a browser viewer, client sharing, and feedback in the context of the
                  scene.
                </p>
                <ul className="mt-5 space-y-2">
                  {landingContent.surveyReasons.map((reason) => (
                    <li className="flex gap-2 text-sm leading-6 text-[#111827]/80" key={reason}>
                      <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-[#9A4D24]" />
                      <span>{reason}</span>
                    </li>
                  ))}
                </ul>
                <a
                  className="mt-7 inline-flex min-h-11 items-center justify-center rounded-full bg-[#FFF5E6] px-5 py-2.5 text-sm font-semibold text-[#111827] transition hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-4 focus-visible:ring-[#FAD4C0]/40"
                  href="#survey"
                >
                  Help shape the product
                </a>
              </AnimatedBentoCard>
            </div>
          </div>
        </section>

        <footer className="border-t border-[#111827]/10 py-8 text-sm text-[#111827]/60">
          <div className="flex flex-col justify-between gap-3 sm:flex-row">
            <p className="font-semibold text-[#111827]">{landingContent.wordmark}</p>
            <p>{landingContent.footerNote}</p>
          </div>
        </footer>
      </div>
    </main>
  );
}
