import { describe, expect, it } from 'vitest';

import { landingContent, surveyFields } from '../src/app/validation/landing-content';

describe('validation landing content', () => {
  it('keeps the Bento landing focused on research validation', () => {
    expect(landingContent.stageBadge).toBe('Concept validation');
    expect(landingContent.hero.headline).toContain('open, review, and discuss in the browser');
    expect(landingContent.transparencyNote).toContain('concept under validation');
  });

  it('defines the required short validation survey fields', () => {
    expect(surveyFields.map((field) => field.id)).toEqual([
      'role',
      'formats',
      'workflow',
      'painPoint',
      'interest',
      'email',
    ]);
  });

  it('avoids production-launch and sales claims in visible copy', () => {
    const forbiddenPhrases = [
      'Start free trial',
      'Book a demo',
      'Get pricing',
      'Trusted by',
      'Enterprise-grade',
      'all-in-one platform',
      'supports every',
      'works with all',
      'production-ready for everyone',
    ];

    const pageCopy = JSON.stringify(landingContent);

    for (const phrase of forbiddenPhrases) {
      expect(pageCopy).not.toContain(phrase);
    }
  });

  it('defines honest ViewMark advantages for the stronger comparison section', () => {
    expect(landingContent.advantages.map((advantage) => advantage.title)).toEqual([
      'More formats, fewer workflow breaks',
      '.max scenes can enter the review pipeline',
      'Processing happens on the server',
      'Adaptable to different 3D pipelines',
    ]);

    const advantageCopy = JSON.stringify(landingContent.advantages);

    expect(advantageCopy).toContain('.max / GLB / GLTF / OBJ-style workflows');
    expect(advantageCopy).toContain('Production scene -> browser review');
    expect(advantageCopy).toContain('conversion and optimization');
    expect(advantageCopy).toContain('Flexible conversion and review workflow');
  });

  it('compares common workflows without overstating production availability', () => {
    expect(landingContent.comparisons).toHaveLength(4);
    expect(landingContent.comparisons.map((comparison) => comparison.title)).toEqual([
      'Chat + screenshots',
      'PDF / static markups',
      'Generic 3D viewers',
      'ViewMark concept',
    ]);

    const viewmarkComparison = landingContent.comparisons.find(
      (comparison) => comparison.title === 'ViewMark concept',
    );

    expect(viewmarkComparison?.potentialAdvantages).toContain(
      'Server-side conversion and optimization',
    );
    expect(viewmarkComparison?.potentialAdvantages).toContain('Browser-based review for clients');
  });

  it('motivates the survey before asking for form input', () => {
    expect(landingContent.surveyMotivation).toContain('file processing');
    expect(landingContent.surveyMotivation).toContain('browser viewing');
  });

  it('adds completion-pass content for richer Bento cards', () => {
    expect(landingContent.navItems.map((item) => item.href)).toEqual([
      '#problem',
      '#concept',
      '#advantages',
      '#survey',
    ]);

    expect(landingContent.workflow.map((step) => step.title)).toContain('Process it on the server');

    for (const feature of landingContent.features) {
      expect(feature.why).toBeTruthy();
      expect(feature.tag).toBeTruthy();
    }

    expect(landingContent.surveyReasons).toEqual([
      'Takes around 3 minutes',
      'No signup or payment required',
      'Helps decide what to build first',
    ]);
  });

  it('keeps the top audience section focused on three balanced audience cards', () => {
    expect(landingContent.audience).toHaveLength(3);
    expect(landingContent.audience.map((card) => card.title)).toEqual([
      'For 3D designers',
      'For visualization studios',
      'For clients',
    ]);
    expect(landingContent.audience.map((card) => card.title)).not.toContain(
      'For teams working with 3D',
    );
  });

  it('positions ViewMark as broader than spatial comments only', () => {
    const pageCopy = JSON.stringify(landingContent);
    const normalizedPageCopy = pageCopy.toLowerCase();

    expect(pageCopy).toContain('3D file');
    expect(normalizedPageCopy).toContain('server-side processing');
    expect(pageCopy).toContain('browser viewer');
    expect(pageCopy).toContain('review pipeline');
    expect(pageCopy).toContain('3D pipelines');
  });
});
